import { ExternalSessionTakeoverStartInputV1Schema } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import { projectExternalSessionOperationProgressV1, resolveExternalSessionOperationTimelineV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionOperationActionResponseV1, ExternalSessionOperationAuthorIntentV1, ExternalSessionOperationRecordV1, ExternalSessionOperationReferenceV1, ExternalSessionOperationSharedPresentationV1, ExternalSessionOperationSemanticRequestV1, ExternalSessionOperationSocketCommandV1, ExternalSessionOperationSocketResponseV1, ExternalSessionPriorStableStorageV1, ExternalSessionTakeoverStartInputV1 } from '@happier-dev/protocol';

import { loadLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import type { StoredCredentials } from '@/persistence';
import type { ExternalSessionMaterializeAccountAdmission, ExternalSessionMaterializeSourceAdmission } from './materializeAction';
import type { ExternalSessionOperationExclusion } from '@/session/external/operationExclusion';
import type { ExternalSessionTakeoverAdmissionActionExecutor } from './takeoverAdmissionAction';
import type { ExternalSessionTranscriptPage } from '@/session/external/providerOps';

import {
  ExternalSessionOperationProgressProjectionAcknowledgementError,
  ExternalSessionOperationRecordReadError,
  ExternalSessionOperationRecordAdmissionError,
  projectExternalSessionTakeoverIdempotencyIntent,
  captureExternalSessionOperationAccountAdmission,
  resolveExternalSessionOperationStartAdmission,
  readExternalSessionOperationStoredEntry,
  type ExternalSessionOperationAccountScope,
  type ExternalSessionOperationPriorTerminalReceiptEvidence,
  writeExternalSessionOperationRecord,
} from './operationRecordStore';
import {
  assertExternalSessionOperationProgressCanBeSelected,
  convergeExternalSessionOperationProgressProjection,
  publishExternalSessionOperationProgress,
  settlePriorTerminalExternalSessionOperationProgressProjections,
} from './operationProgressPublisher';
import {
  resolveOccurrenceBoundExternalSessionFollowSurface,
} from './providerOpsResolution';
import {
  createExternalSessionSourceGenerationAnchor,
} from './sourceGenerationAnchor';
import { assertTakeoverSourceRecordsReadable } from './takeoverSourceContinuity';
import { ExternalSessionPersistedTakeoverPreflightError } from './persistedTakeoverPreflightError';

type TakeoverSemanticRequest = Extract<
  ExternalSessionOperationSemanticRequestV1,
  { plan: 'takeover' }
>;
type TakeoverStartIntent = ExternalSessionTakeoverStartInputV1['request'];
const TAKEOVER_SOURCE_CAPTURE_MAX_BYTES = 512 * 1024;

export async function captureExternalSessionTakeoverSourceSnapshot(
  readPage: () => Promise<Partial<Pick<ExternalSessionTranscriptPage, 'tailCursor' | 'diagnostics'>>>,
): Promise<Readonly<{
  sourceGeneration: string;
  sourceSnapshotEvidenceRef: string;
}>> {
  const page = await readPage().catch(() => {
    throw new Error('external_session_takeover_start_source_unavailable');
  });
  assertTakeoverSourceRecordsReadable(page.diagnostics);
  const sourceSnapshotEvidenceRef =
    typeof page.tailCursor === 'string' ? page.tailCursor : '';
  if (
    !sourceSnapshotEvidenceRef.trim()
    || sourceSnapshotEvidenceRef.length > 4_096
  ) {
    throw new Error('external_session_takeover_start_source_unavailable');
  }
  return {
    sourceGeneration:
      createExternalSessionSourceGenerationAnchor(sourceSnapshotEvidenceRef),
    sourceSnapshotEvidenceRef,
  };
}

type TakeoverExecutionContext = Parameters<ExternalSessionTakeoverAdmissionActionExecutor['resume']>[2];

type TakeoverStartDependencies = Readonly<{
  activeServerDir: string;
  operationExclusion: ExternalSessionOperationExclusion;
  describeSession(
    request: TakeoverStartIntent,
    sourceAdmission?: ExternalSessionMaterializeSourceAdmission,
    credentials?: StoredCredentials,
  ): Promise<Readonly<{
    request: TakeoverSemanticRequest;
    sourceSnapshotEvidenceRef: string;
    linkedSessionRevision: number;
  }>>;
  sendHistoricalCommand(
    command: ExternalSessionOperationSocketCommandV1,
  ): Promise<ExternalSessionOperationSocketResponseV1>;
  validateProgressSelection(input: Readonly<{
    credentials?: StoredCredentials;
    accountScope?: ExternalSessionOperationAccountScope;
    sessionId: string;
    progress: ReturnType<typeof projectExternalSessionOperationProgressV1>;
    priorTerminalRecords: readonly ExternalSessionOperationRecordV1[];
    priorTerminalReceiptEvidence?:
      readonly ExternalSessionOperationPriorTerminalReceiptEvidence[];
  }>): Promise<ExternalSessionOperationSharedPresentationV1 | undefined>;
  publishProgress(input: Readonly<{
    credentials?: StoredCredentials;
    accountScope?: ExternalSessionOperationAccountScope;
    sessionId: string;
    progress: ReturnType<typeof projectExternalSessionOperationProgressV1>;
    allowDifferentTerminalReplacement?: boolean;
    expectedDifferentTerminalPresentation?:
      ExternalSessionOperationSharedPresentationV1;
  }>): Promise<ExternalSessionOperationRecordV1 | void>;
  convergeProgress?(
    record: ExternalSessionOperationRecordV1,
    admission?: ExternalSessionMaterializeAccountAdmission,
  ): Promise<ExternalSessionOperationRecordV1>;
  settlePriorTerminalProgressProjection?(
    priorTerminalRecords: readonly ExternalSessionOperationRecordV1[],
    incoming: ExternalSessionOperationRecordV1,
    admission?: ExternalSessionMaterializeAccountAdmission,
  ): Promise<void>;
  runAdmitted?(
    record: ExternalSessionOperationRecordV1,
    accountAdmission: ExternalSessionMaterializeAccountAdmission | undefined,
    executionContext: TakeoverExecutionContext,
  ): Promise<ExternalSessionOperationActionResponseV1>;
  nowMs?: () => number;
}>;

export type ExternalSessionTakeoverStartActionExecutor = Readonly<{
  start(
    input: unknown,
    context?: Readonly<{
      signal?: AbortSignal;
      executionContext?: TakeoverExecutionContext;
      /** Host-stamped private contextual-author admission evidence. */
      authorIntent?: ExternalSessionOperationAuthorIntentV1;
      /**
       * Pinned authenticated Account scope captured at admission. When the
       * caller supplies it, every admission re-read, exclusion acquisition,
       * and record write of this call resolves inside the pinned Account's
       * partition even if the ambient Account changes; otherwise
       * the executor captures the scope itself at its admission boundary.
       */
      accountScope?: ExternalSessionOperationAccountScope;
      credentials?: StoredCredentials;
      sourceAdmission?: ExternalSessionMaterializeSourceAdmission;
    }>,
  ): Promise<ExternalSessionOperationActionResponseV1>;
}>;

export type ExternalSessionPluginTakeoverStartActionExecutor =
  ExternalSessionTakeoverStartActionExecutor & Readonly<{
  startPluginTakeover(
    input: unknown,
    context: Readonly<{
      authorIntent: Extract<
        ExternalSessionOperationAuthorIntentV1,
        { kind: 'takeover' }
      >;
      signal?: AbortSignal;
      accountScope?: ExternalSessionOperationAccountScope;
      credentials?: StoredCredentials;
      sourceAdmission?: ExternalSessionMaterializeSourceAdmission;
    }>,
  ): Promise<
    | Readonly<{
      ok: true;
      operation: ExternalSessionOperationReferenceV1;
    }>
    | Extract<ExternalSessionOperationActionResponseV1, { ok: false }>
  >;
}>;

class SettledTakeoverReplayError extends Error {}

export function createDefaultExternalSessionTakeoverStartActionExecutor(
  input: Readonly<{
    activeServerDir: string;
    operationExclusion: ExternalSessionOperationExclusion;
    publishProgress: TakeoverStartDependencies['publishProgress'];
    sendHistoricalCommand: TakeoverStartDependencies['sendHistoricalCommand'];
    runAdmitted: NonNullable<TakeoverStartDependencies['runAdmitted']>;
  }>,
): ExternalSessionPluginTakeoverStartActionExecutor {
  return createExternalSessionTakeoverStartActionExecutor({
    ...input,
    convergeProgress: async (record, admission) => {
      let acknowledgementFailure: ExternalSessionOperationProgressProjectionAcknowledgementError | undefined;
      try {
        await convergeExternalSessionOperationProgressProjection(
          input.activeServerDir,
          record,
          {
            ...admission,
            allowSettledTerminalPredecessorReplacement: true,
          },
        );
      } catch (error) {
        if (!(error instanceof ExternalSessionOperationProgressProjectionAcknowledgementError)
          || error.reason !== 'operation_not_found') {
          throw error;
        }
        acknowledgementFailure = error;
      }
      // Completion can reach the Home before the phase runner compacts the
      // private record. The receipt is still authoritative for this replay.
      const converged = await readExternalSessionOperationStoredEntry(
        input.activeServerDir,
        record.operationId,
        admission?.accountScope,
      );
      if (converged?.kind === 'terminal_receipt') {
        throw new SettledTakeoverReplayError();
      }
      if (acknowledgementFailure) throw acknowledgementFailure;
      if (!converged) {
        throw new Error(
          'external_session_operation_progress_convergence_record_missing',
        );
      }
      return converged.record;
    },
    settlePriorTerminalProgressProjection: async (priorTerminalRecords, _incoming, admission) => {
      await settlePriorTerminalExternalSessionOperationProgressProjections(
        input.activeServerDir,
        priorTerminalRecords,
        {
          ...admission,
          sessionAdmissionLockHeld: true,
          publish: async (publishInput) =>
            await publishExternalSessionOperationProgress({
              ...publishInput,
              sessionAdmissionLockHeld: true,
            }),
        },
      );
    },
    validateProgressSelection:
      assertExternalSessionOperationProgressCanBeSelected,
    describeSession: async (intent, sourceAdmission, admittedCredentials) => {
      const credentials = sourceAdmission?.credentials ?? admittedCredentials;
      if (!credentials) throw new Error('external_session_takeover_start_unauthenticated');
      const loaded = sourceAdmission
        ? { ok: true as const, session: sourceAdmission.linked }
        : await loadLinkedExternalSession({
        credentials,
        sessionId: intent.sessionId,
        machineId: intent.source.machineId,
      });
      if (!loaded.ok) {
        if (loaded.error === 'linked_session_reconciliation_required') {
          throw new Error('linked_session_reconciliation_required');
        }
        throw new Error('external_session_takeover_start_source_unavailable');
      }
      const linked = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(loaded.session.metadata);
      if (
        !linked?.qualifiedIdentity
        || loaded.session.remoteSessionId !== intent.source.remoteSessionId
        || loaded.session.linkGeneration !== intent.source.linkGeneration
        || JSON.stringify(linked.qualifiedIdentity)
          !== JSON.stringify(intent.source.qualifiedIdentity)
      ) {
        throw new Error('external_session_takeover_start_source_changed');
      }
      const resolved = await resolveOccurrenceBoundExternalSessionFollowSurface(
        loaded.session.agentId,
        loaded.session.linkGeneration,
      );
      if (resolved.resource.retirementSignal?.aborted) {
        throw new Error('external_session_takeover_start_source_changed');
      }
      if (!resolved.providerOps.pageTranscript) {
        throw new Error('external_session_takeover_start_source_unavailable');
      }
      const captured = await captureExternalSessionTakeoverSourceSnapshot(
        async () => await resolved.providerOps.pageTranscript!({
          source: loaded.session.source,
          remoteSessionId: loaded.session.remoteSessionId,
          direction: 'older',
          maxBytes: TAKEOVER_SOURCE_CAPTURE_MAX_BYTES,
        }),
      );
      return {
        request: {
          ...intent,
          source: {
            ...intent.source,
            sourceGeneration: captured.sourceGeneration,
            sourceCustody: resolved.sourceCustody,
          },
        },
        sourceSnapshotEvidenceRef: captured.sourceSnapshotEvidenceRef,
        linkedSessionRevision: Number.isSafeInteger(
          Number(loaded.session.rawSession.metadataVersion),
        )
          ? Number(loaded.session.rawSession.metadataVersion)
          : 0,
      };
    },
  });
}

function classifyStartFailure(error: unknown): ExternalSessionOperationActionResponseV1 {
  if (error instanceof SettledTakeoverReplayError) {
    return settledTakeoverReplayFailure();
  }
  if (error instanceof ExternalSessionPersistedTakeoverPreflightError) {
    return failure(error.actionCode, error.message);
  }
  const code = error instanceof Error ? error.message : '';
  if (error instanceof ExternalSessionOperationRecordAdmissionError) {
    if (error.reason === 'session_operation_active') return activeOperationFailure();
    if (error.reason === 'conflicting_operation') return idempotencyConflictFailure();
    return failure('internal_error', 'Takeover operation inventory could not be read.');
  }
  if (code === 'external_session_takeover_start_source_changed') {
    return failure('source_changed', 'Linked external session identity changed.');
  }
  if (code === 'external_session_takeover_start_source_unavailable') {
    return failure('source_unavailable', 'Linked external session source is unavailable.');
  }
  if (code === 'linked_session_reconciliation_required') {
    return failure(
      'reconciliation_required',
      'Linked external session metadata requires reconciliation.',
    );
  }
  if (code === 'external_session_operation_projection_conflict') {
    return activeOperationFailure();
  }
  return failure('internal_error', 'Takeover operation could not be started.');
}

function failure(
  code: Extract<ExternalSessionOperationActionResponseV1, { ok: false }>['error']['code'],
  message: string,
): Extract<ExternalSessionOperationActionResponseV1, { ok: false }> {
  return { ok: false, error: { code, message } };
}

function activeOperationFailure() {
  return failure('operation_conflict', 'Another external-session operation is active.');
}

function idempotencyConflictFailure() {
  return failure('operation_conflict', 'Takeover idempotency request changed.');
}

function settledTakeoverReplayFailure() {
  return failure(
    'invalid_state',
    'The settled takeover no longer has private recovery state.',
  );
}

function emptyCheckpoint(): ExternalSessionOperationRecordV1['checkpoint'] {
  return {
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
  };
}

function success(
  record: ExternalSessionOperationRecordV1,
): ExternalSessionOperationActionResponseV1 {
  return {
    ok: true,
    progress: projectExternalSessionOperationProgressV1(record),
  };
}

async function readConvergedTakeoverOperation(
  dependencies: Pick<
    TakeoverStartDependencies,
    'activeServerDir'
  >,
  intent: TakeoverStartIntent,
  waitForRelease?: Extract<
    Awaited<ReturnType<ExternalSessionOperationExclusion['acquire']>>,
    { status: 'converged' }
  >['waitForRelease'],
  waitInput?: Readonly<{ signal?: AbortSignal }>,
  authorIntent?: ExternalSessionOperationAuthorIntentV1,
  accountScope?: ExternalSessionOperationAccountScope,
): Promise<
  | Readonly<{ status: 'record'; record: ExternalSessionOperationRecordV1 }>
  | Readonly<{ status: 'terminal_receipt' }>
  | Readonly<{ status: 'conflict' | 'session_operation_active' }>
  | Readonly<{ status: 'retry_acquire' }>
  | Readonly<{ status: 'failed' }>
> {
  const resolveDurableAdmission = async () =>
    await resolveExternalSessionOperationStartAdmission({
      activeServerDir: dependencies.activeServerDir,
      durableIdempotencyKey: intent.idempotencyKey,
      intent,
      ...(authorIntent ? { authorIntent } : {}),
      ...(accountScope ? { accountScope } : {}),
    });
  const published = await resolveDurableAdmission();
  if (published.kind === 'existing_record') {
    return { status: 'record', record: published.record };
  }
  if (published.kind === 'terminal_receipt') {
    return { status: 'terminal_receipt' };
  }
  if (published.kind === 'conflict' || published.kind === 'session_operation_active') {
    return { status: published.kind };
  }
  if (published.kind === 'legacy_unavailable') return { status: 'failed' };
  if (!waitForRelease) return { status: 'failed' };
  let waited: Awaited<ReturnType<NonNullable<typeof waitForRelease>>>;
  try {
    waited = await waitForRelease(waitInput);
  } catch {
    return { status: 'failed' };
  }
  if (waited.status !== 'ready') return { status: 'failed' };
  const afterWait = await resolveDurableAdmission();
  if (afterWait.kind === 'existing_record') {
    return { status: 'record', record: afterWait.record };
  }
  if (afterWait.kind === 'terminal_receipt') {
    return { status: 'terminal_receipt' };
  }
  if (afterWait.kind === 'conflict' || afterWait.kind === 'session_operation_active') {
    return { status: afterWait.kind };
  }
  if (afterWait.kind === 'legacy_unavailable') return { status: 'failed' };
  return { status: 'retry_acquire' };
}

export function createExternalSessionTakeoverStartActionExecutor(
  dependencies: TakeoverStartDependencies,
): ExternalSessionPluginTakeoverStartActionExecutor {
  const nowMs = dependencies.nowMs ?? Date.now;

  const executor: ExternalSessionPluginTakeoverStartActionExecutor = Object.freeze({
    async start(raw, context) {
      const parsed = ExternalSessionTakeoverStartInputV1Schema.safeParse(raw);
      if (!parsed.success || parsed.data.request.plan !== 'takeover') {
        return failure('invalid_state', 'Invalid takeover operation request.');
      }
      const intent = parsed.data.request;
      const accountAdmission = context?.sourceAdmission
        ?? await captureExternalSessionOperationAccountAdmission(dependencies.activeServerDir, context?.credentials);
      const credentials = accountAdmission?.credentials;
      const admissionAccountScope = accountAdmission?.accountScope ?? context?.accountScope;
      let admission: Awaited<ReturnType<
        typeof resolveExternalSessionOperationStartAdmission
      >>;
      try {
        admission = await resolveExternalSessionOperationStartAdmission({
          activeServerDir: dependencies.activeServerDir,
          durableIdempotencyKey: intent.idempotencyKey,
          intent,
          ...(context?.authorIntent
            ? { authorIntent: context.authorIntent }
            : {}),
          ...(admissionAccountScope
            ? { accountScope: admissionAccountScope }
            : {}),
        });
      } catch (error) {
        if (
          error instanceof ExternalSessionOperationRecordReadError
          || error instanceof ExternalSessionOperationRecordAdmissionError
        ) {
          return failure(
            'internal_error',
            'Takeover operation inventory could not be read.',
          );
        }
        throw error;
      }
      if (admission.kind === 'session_operation_active') return activeOperationFailure();
      if (admission.kind === 'conflict') return idempotencyConflictFailure();
      if (admission.kind === 'legacy_unavailable') {
        return failure(
          'source_unavailable',
          'A legacy takeover operation cannot be safely resumed.',
        );
      }
      if (admission.kind === 'terminal_receipt') {
        return settledTakeoverReplayFailure();
      }
      if (admission.kind === 'existing_record') {
        const existing = admission.record;
        if (
          existing.request.plan !== 'takeover'
          || JSON.stringify(
            projectExternalSessionTakeoverIdempotencyIntent(existing.request),
          ) !== JSON.stringify(
            projectExternalSessionTakeoverIdempotencyIntent(intent),
          )
        ) {
          return idempotencyConflictFailure();
        }
        try {
          const converged = dependencies.convergeProgress
            ? await dependencies.convergeProgress(existing, accountAdmission)
            : await dependencies.publishProgress({
              ...accountAdmission,
              sessionId: existing.request.sessionId,
              progress: projectExternalSessionOperationProgressV1(existing),
            }) ?? existing;
          return success(converged);
        } catch (error) {
          return classifyStartFailure(error);
        }
      }
      const operationId = admission.operationId;
      let described: Awaited<ReturnType<TakeoverStartDependencies['describeSession']>>;
      try {
        described = await dependencies.describeSession(intent, context?.sourceAdmission, credentials ?? undefined);
      } catch (error) {
        return classifyStartFailure(error);
      }
      const request = described.request;
      if (
        JSON.stringify(
          projectExternalSessionTakeoverIdempotencyIntent(request),
        ) !== JSON.stringify(
          projectExternalSessionTakeoverIdempotencyIntent(intent),
        )
      ) {
        return failure('source_changed', 'Linked external session identity changed.');
      }
      const exclusionRequest = {
        kind: 'takeover',
        sessionId: request.sessionId,
        requestId: request.idempotencyKey,
        sourceIdentity: JSON.stringify(request.source.qualifiedIdentity),
        sourceGeneration: request.source.sourceGeneration,
        plan: request.targetStorageMode,
      } as const;
      const exclusionAcquireInput: Readonly<{
        signal?: AbortSignal;
        accountSubject?: string;
      }> | undefined = context?.signal || admissionAccountScope
        ? {
          ...(context?.signal ? { signal: context.signal } : {}),
          ...(admissionAccountScope
            ? { accountSubject: admissionAccountScope.accountSubject }
            : {}),
        }
        : undefined;
      let acquired: Awaited<ReturnType<ExternalSessionOperationExclusion['acquire']>>;
      try {
        acquired = await dependencies.operationExclusion.acquire(
          exclusionRequest,
          exclusionAcquireInput,
        );
      } catch (error) {
        return classifyStartFailure(error);
      }
      while (acquired.status === 'converged') {
        let converged: Awaited<ReturnType<
          typeof readConvergedTakeoverOperation
        >>;
        try {
          converged = await readConvergedTakeoverOperation(
            dependencies,
            intent,
            acquired.waitForRelease,
            context?.signal ? { signal: context.signal } : undefined,
            context?.authorIntent,
            admissionAccountScope ?? undefined,
          );
        } catch (error) {
          if (error instanceof ExternalSessionOperationRecordReadError) {
            return failure(
              'internal_error',
              'Takeover operation record could not be read.',
            );
          }
          return failure(
            'internal_error',
            'Takeover operation convergence could not be observed.',
          );
        }
        if (converged.status === 'failed') {
          return failure(
            'internal_error',
            'Takeover operation convergence could not be observed.',
          );
        }
        if (converged.status === 'terminal_receipt') {
          return settledTakeoverReplayFailure();
        }
        if (converged.status === 'session_operation_active') return activeOperationFailure();
        if (converged.status === 'conflict') return idempotencyConflictFailure();
        if (converged.status === 'record') {
          const convergedRecord = converged.record;
          if (
            convergedRecord.request.plan !== 'takeover'
            || JSON.stringify(
              projectExternalSessionTakeoverIdempotencyIntent(
                convergedRecord.request,
              ),
            ) !== JSON.stringify(
              projectExternalSessionTakeoverIdempotencyIntent(intent),
            )
          ) {
            return idempotencyConflictFailure();
          }
          try {
            const published = dependencies.convergeProgress
              ? await dependencies.convergeProgress(convergedRecord, accountAdmission)
              : await dependencies.publishProgress({
                ...accountAdmission,
                sessionId: convergedRecord.request.sessionId,
                progress: projectExternalSessionOperationProgressV1(
                  convergedRecord,
                ),
              }) ?? convergedRecord;
            return success(published);
          } catch (error) {
            return classifyStartFailure(error);
          }
        }
        try {
          acquired = await dependencies.operationExclusion.acquire(
            exclusionRequest,
            exclusionAcquireInput,
          );
        } catch (error) {
          return classifyStartFailure(error);
        }
      }
      if (acquired.status !== 'acquired') {
        return activeOperationFailure();
      }

      let record: ExternalSessionOperationRecordV1;
      try {
        const authority = await dependencies.sendHistoricalCommand({
          v: 1,
          kind: 'inspect',
          claim: {
            sessionId: request.sessionId,
            operationId,
            operationClaimId: acquired.claim.record.claimId,
          },
          expectedRevision: 0,
        });
        if (
          authority.kind !== 'authority'
          || authority.claim.sessionId !== request.sessionId
          || authority.claim.operationId !== operationId
          || authority.claim.operationClaimId !== acquired.claim.record.claimId
          || authority.revision !== 0
        ) {
          throw new Error('external_session_takeover_start_source_unavailable');
        }
        const priorStableStorage: ExternalSessionPriorStableStorageV1 =
          authority.priorStableStorage;
        const createdAtMs = nowMs();
        let expectedDifferentTerminalPresentation:
          ExternalSessionOperationSharedPresentationV1 | undefined;
        record = await writeExternalSessionOperationRecord(
          dependencies.activeServerDir,
          {
            v: 1,
            operationId,
            revision: 0,
            request,
            status: 'awaiting_user_resume',
            phase: 'validating',
            timeline: resolveExternalSessionOperationTimelineV1(request),
            createdAtMs,
            updatedAtMs: createdAtMs,
            priorStableStorage,
            currentStorageState: priorStableStorage.state,
            ...(priorStableStorage.state === 'snapshot_complete'
              ? { publication: priorStableStorage.publication }
              : {}),
            checkpoint: emptyCheckpoint(),
            bindings: {
              operationClaimId: acquired.claim.record.claimId,
            },
            progressProjection: {
              acknowledgedRevision: null,
            },
            ...(context?.authorIntent
              ? { authorIntent: context.authorIntent }
              : {}),
            canonicalOwnerEvidence: {
              linkedSessionRevision: described.linkedSessionRevision,
              sourceSnapshotEvidenceRef:
                described.sourceSnapshotEvidenceRef,
            },
            fence: { kind: 'none' },
            retryTargetPhase: 'validating',
          },
          {
            ...(admissionAccountScope
              ? { accountScope: admissionAccountScope }
              : {}),
            ...(dependencies.settlePriorTerminalProgressProjection
              ? {
                settlePriorTerminalProgressProjection:
                  async (prior, incoming) => await dependencies.settlePriorTerminalProgressProjection!(prior, incoming, accountAdmission),
              }
              : {}),
            validateSessionAdmission: async (
              _current,
              incoming,
              priorTerminalRecords,
              priorTerminalReceiptEvidence,
            ) => {
              expectedDifferentTerminalPresentation =
                await dependencies.validateProgressSelection({
                  ...accountAdmission,
                  sessionId: incoming.request.sessionId,
                  progress:
                    projectExternalSessionOperationProgressV1(incoming),
                  priorTerminalRecords,
                  priorTerminalReceiptEvidence,
                });
              return expectedDifferentTerminalPresentation;
            },
          },
        );
        if (record.operationId !== operationId) {
          const convergedRecord = dependencies.convergeProgress
            ? await dependencies.convergeProgress(record, accountAdmission)
            : await dependencies.publishProgress({
              ...accountAdmission,
              sessionId: record.request.sessionId,
              progress: projectExternalSessionOperationProgressV1(record),
            }) ?? record;
          return success(convergedRecord);
        }
        record = await dependencies.publishProgress({
          ...accountAdmission,
          sessionId: request.sessionId,
          progress: projectExternalSessionOperationProgressV1(record),
          ...(expectedDifferentTerminalPresentation
            ? {
              allowDifferentTerminalReplacement: true,
              expectedDifferentTerminalPresentation,
            }
            : {}),
        }) ?? record;
      } catch (error) {
        return classifyStartFailure(error);
      } finally {
        await acquired.claim.release().catch(() => undefined);
      }
      // The phase runner takes the operation claim itself. Start has already
      // admitted the work and left a durable recovery checkpoint.
      try {
        return dependencies.runAdmitted
          ? await dependencies.runAdmitted(record, accountAdmission, context?.executionContext)
          : success(record);
      } catch (error) {
        return classifyStartFailure(error);
      }
    },
    async startPluginTakeover(raw, context) {
      const parsed = ExternalSessionTakeoverStartInputV1Schema.safeParse(raw);
      if (!parsed.success || parsed.data.request.plan !== 'takeover') {
        return failure('invalid_state', 'Invalid takeover operation request.');
      }
      // Capture the exact authenticated Account scope once for this public
      // call: the wrapped Start consumes the pin, and the post-failure
      // follow-up re-read below reuses the same pin so both observe the same
      // Account partition.
      const accountAdmission = context.sourceAdmission
        ?? await captureExternalSessionOperationAccountAdmission(dependencies.activeServerDir, context.credentials);
      const credentials = accountAdmission?.credentials;
      const admissionAccountScope = accountAdmission?.accountScope ?? context.accountScope;
      const result = await executor.start(raw, {
        ...(credentials ? { credentials } : {}),
        ...(context.sourceAdmission ? { sourceAdmission: context.sourceAdmission } : {}),
        ...(context?.signal ? { signal: context.signal } : {}),
        authorIntent: context.authorIntent,
        ...(admissionAccountScope
          ? { accountScope: admissionAccountScope }
          : {}),
      });
      if (result.ok) {
        return {
          ok: true,
          operation: {
            sessionId: parsed.data.request.sessionId,
            operationId: result.progress.operationId,
            revision: result.progress.revision,
          },
        };
      }

      // Once the durable record/receipt exists, a late cancellation, lost
      // response, projection failure, or other unknown outcome cannot be
      // relabelled as "no effect". Re-read the canonical admission owner and
      // return only its public reference.
      try {
        const admitted = await resolveExternalSessionOperationStartAdmission({
          activeServerDir: dependencies.activeServerDir,
          durableIdempotencyKey: parsed.data.request.idempotencyKey,
          intent: parsed.data.request,
          authorIntent: context.authorIntent,
          ...(admissionAccountScope
            ? { accountScope: admissionAccountScope }
            : {}),
        });
        if (admitted.kind === 'existing_record') {
          return {
            ok: true,
            operation: {
              sessionId: admitted.record.request.sessionId,
              operationId: admitted.record.operationId,
              revision: admitted.record.revision,
            },
          };
        }
        if (admitted.kind === 'terminal_receipt') {
          return {
            ok: true,
            operation: admitted.receipt.reference,
          };
        }
      } catch {
        // Preserve the canonical Start failure if the follow-up read cannot
        // prove that admission committed.
      }
      return result as Extract<
        ExternalSessionOperationActionResponseV1,
        { ok: false }
      >;
    },
  });
  return executor;
}
