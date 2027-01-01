import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteFailureSchema, ActionOperationAcceptedResultSchema, createActionExecuteFailureError, type ActionApprovalRequestCreatedResult, type ActionOperationAcceptedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { hasPresentUserActionConsentV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { ReadWorkspaceSyncFileResultV1Schema, ReadWorkspaceSyncFileV1Schema, WorkspaceSyncConflictPageRequestV1Schema, WorkspaceSyncConflictPageV1Schema, WorkspaceSyncRelationshipIdV1Schema, WorkspaceSyncLegacyStateInspectionV1Schema, WorkspaceSyncStatusV1Schema, WorkspaceSyncConflictResolveActionInputV1Schema, WorkspaceSyncConflictResolutionResultV1Schema, WorkspaceSyncConflictInspectRpcRequestV1Schema, WorkspaceSyncConflictInspectRpcResultV1Schema, type WorkspaceSyncConflictResolutionV1, type WorkspaceSyncConflictResolutionResultV1, type WorkspaceSyncConflictInspectRpcRequestV1, type WorkspaceSyncConflictInspectRpcResultV1, type ReadWorkspaceSyncFileResultV1, type ReadWorkspaceSyncFileV1, type WorkspaceSyncConflictPageV1, type WorkspaceSyncStatusV1, type WorkspaceSyncLegacyStateInspectionV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { WorkspaceSyncRelationshipsListActionOutputV1Schema, WorkspaceSyncRelationshipTerminateRpcResultV1Schema, type WorkspaceSyncRelationshipTerminateRpcResultV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { WorkspaceSyncRelationshipsListRpcRequestV1Schema, WorkspaceSyncRelationshipsListRpcResultV1Schema,
    type WorkspaceSyncRequesterAvailabilityV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { createRpcCallError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { readActionFailureEnvelope, readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { ProjectWorkerCopyRetireInputV1Schema, type ProjectWorkerCopyRetireInputV1 } from '@happier-dev/protocol/actions/specs/projectWorkers';
import type { WorkspaceSyncCommittedCopyPreviewV1, WorkspaceSyncCommittedCopyPreviewResultV1,
} from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncCommittedCopyV1';

import { randomUUID } from '@/platform/randomUUID';
import { WorkspaceSyncStatusWatchRequestV1Schema, WorkspaceSyncStatusWatchResultV1Schema,
    type WorkspaceSyncStatusWatchRequestV1, type WorkspaceSyncStatusWatchResultV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

type WorkspaceSyncControllerScope = Readonly<{
    controllerMachineId: string;
    serverId?: string | null;
    accountId?: string | null;
    signal?: AbortSignal;
}>;

type WorkspaceSyncRelationshipScope = WorkspaceSyncControllerScope & Readonly<{
    relationshipId: string;
}>;

export type WorkspaceSyncCommittedCopyReviewResult =
    | (Extract<WorkspaceSyncCommittedCopyPreviewResultV1, { ok: true }> & Readonly<{ retirementInput: ProjectWorkerCopyRetireInputV1 }>)
    | Extract<WorkspaceSyncCommittedCopyPreviewResultV1, { ok: false }>;

/** Read-only review discovery; only the separately confirmed retirement Action may remove bytes. */
export async function getWorkspaceSyncCommittedCopyPreview(input: Readonly<{
    accountId: string;
    request: WorkspaceSyncCommittedCopyPreviewV1;
    signal?: AbortSignal;
}>): Promise<WorkspaceSyncCommittedCopyReviewResult> {
    if (!input.accountId.trim()) throw new Error('Workspace copy preview Account is unavailable');
    const request = input.request;
    // Machine-store invalidation imports these readers; load the Action front door only for an actual inspection.
    const { executeProjectWorkerActionV1 } = await import('@/sync/ops/actions/projectWorkerActions');
    const result = await executeProjectWorkerActionV1('projects.worker.copy.inspect', request, {
        expectedAccountId: input.accountId, ...(input.signal ? { signal: input.signal } : {}),
    });
    if (!result.ok) return result;
    return { ...result, retirementInput: ProjectWorkerCopyRetireInputV1Schema.parse({
        workspace: request.workspace, machineId: request.machineId, expectedRelationship: request.expectedRelationship,
        removeTargetCopy: { workspaceRefId: result.preview.workspaceRefId, rootFingerprint: result.preview.rootFingerprint },
    }) };
}

function unsupported(method: string): never {
    throw new Error(`Unsupported response from machine RPC (${method})`);
}

function strictRecord(value: unknown, keys: readonly string[], method: string): Readonly<Record<string, unknown>> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) unsupported(method);
    const record = value as Readonly<Record<string, unknown>>;
    const actualKeys = Object.keys(record);
    if (actualKeys.length !== keys.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(record, key))) {
        unsupported(method);
    }
    return record;
}

async function callWorkspaceSync<R>(
    scope: WorkspaceSyncControllerScope,
    method: string,
    payload: unknown,
): Promise<R> {
    const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
    const response = await machineRpcWithServerScope<R, unknown>({
        machineId: scope.controllerMachineId,
        serverId: scope.serverId,
        accountId: scope.accountId,
        method,
        payload,
        ...(scope.signal ? { signal: scope.signal } : {}),
    });
    // An encrypted transport hands a daemon handler's refusal back as the response value. Raise it here, once,
    // so every caller keeps the daemon's typed code instead of reading it as an unsupported response.
    assertWorkspaceSyncRpcSuccess(response);
    return response;
}

/** Filesystem roots belong to the addressed requester, separately from Machine metadata. */
export async function readWorkspaceSyncRequesterAvailability(scope: WorkspaceSyncControllerScope): Promise<WorkspaceSyncRequesterAvailabilityV1 | null> {
    const result = WorkspaceSyncRelationshipsListRpcResultV1Schema.parse(await callWorkspaceSync(scope,
        RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST,
        WorkspaceSyncRelationshipsListRpcRequestV1Schema.parse({ requesterAvailability: true })));
    return result.requesterAvailability ?? null;
}

/** Preserve handler refusals on both the direct observation transport and subordinate Action reads. */
export function assertWorkspaceSyncRpcSuccess(response: unknown): void {
    readMachineActionRpcResult(response);
}

function parseStatusEnvelope(raw: unknown, method: string): WorkspaceSyncStatusV1 {
    const record = strictRecord(raw, ['status'], method);
    const parsed = WorkspaceSyncStatusV1Schema.safeParse(record.status);
    return parsed.success ? parsed.data : unsupported(method);
}

function parseApprovedWorkspaceSyncConflictResult(
    raw: unknown,
    method: string,
    subordinateRpcFailure: unknown,
): WorkspaceSyncConflictResolutionResultV1 {
    const decision = strictRecord(raw, ['ok', 'status', 'execution'], method);
    if (decision.ok !== true || (decision.status !== 'executed' && decision.status !== 'failed')) {
        return unsupported(method);
    }
    const execution = decision.execution;
    if (!execution || typeof execution !== 'object' || Array.isArray(execution)) {
        return unsupported(method);
    }
    const executionRecord = execution as Readonly<Record<string, unknown>>;

    if (decision.status === 'failed') {
        if (executionRecord.ok !== false) return unsupported(method);
        const recordedErrorCode = typeof executionRecord.errorCode === 'string'
            && executionRecord.errorCode.trim().length > 0
            ? executionRecord.errorCode.trim()
            : 'approval_execution_failed';
        const subordinateRpcErrorCode = readRpcErrorCode(subordinateRpcFailure);
        // The shared Action executor intentionally normalizes unknown RPC-domain
        // codes to `action_failed`. Preserve the exact typed failure from this
        // synchronous subordinate RPC while the recorded result remains the
        // authority for whether the approved execution succeeded or failed.
        if (recordedErrorCode === 'action_failed' && subordinateRpcErrorCode) throw subordinateRpcFailure;
        const recordedError = typeof executionRecord.error === 'string'
            && executionRecord.error.trim().length > 0
            ? executionRecord.error.trim()
            : recordedErrorCode;
        const failure = readActionFailureEnvelope({ ...executionRecord, errorCode: recordedErrorCode, error: recordedError })!;
        throw createActionExecuteFailureError(failure);
    }

    if (executionRecord.ok !== true) return unsupported(method);
    const parsed = WorkspaceSyncConflictResolutionResultV1Schema.safeParse(executionRecord.result);
    return parsed.success ? parsed.data : unsupported(method);
}

async function runRelationshipCommand(
    scope: WorkspaceSyncRelationshipScope,
    method: string,
): Promise<WorkspaceSyncStatusV1> {
    const payload = WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: scope.relationshipId });
    return parseStatusEnvelope(await callWorkspaceSync(scope, method, payload), method);
}

async function runRelationshipLifecycleCommand(
    scope: WorkspaceSyncRelationshipScope,
    method: string,
): Promise<void> {
    const payload = WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: scope.relationshipId });
    const record = strictRecord(await callWorkspaceSync(scope, method, payload), ['ok'], method);
    if (record.ok !== true) unsupported(method);
}

export type WorkspaceSyncStatusListSnapshot = Readonly<{
    statuses: readonly WorkspaceSyncStatusV1[];
    statusRevision?: number;
}>;

export async function listWorkspaceSyncStatusSnapshot(
    scope: WorkspaceSyncControllerScope & Pick<WorkspaceSyncStatusWatchRequestV1, 'relationshipIds'>,
): Promise<WorkspaceSyncStatusListSnapshot> {
    const result = WorkspaceSyncRelationshipsListActionOutputV1Schema.parse(await executeWorkspaceSyncRead(
        scope, 'workspace.sync.relationships.list', { controllerMachineId: scope.controllerMachineId,
            ...(scope.relationshipIds === undefined ? {} : { relationshipIds: scope.relationshipIds }) },
    ));
    return {
        statuses: result.relationships.flatMap(({ status }) => status ? [status] : []),
        ...(result.statusRevision !== undefined ? { statusRevision: result.statusRevision } : {}),
    };
}

export async function listWorkspaceSyncStatuses(
    scope: WorkspaceSyncControllerScope,
): Promise<readonly WorkspaceSyncStatusV1[]> {
    return (await listWorkspaceSyncStatusSnapshot(scope)).statuses;
}

async function executeWorkspaceSyncRead(scope: WorkspaceSyncControllerScope, actionId: ActionId, input: unknown): Promise<unknown> {
    // Status-store imports participate in bootstrap; resolve the Action graph only for a read.
    const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    return createFrontDoorUiActionExecutor(undefined, { serverId: scope.serverId ?? undefined })(actionId, input, {
        ...(scope.signal ? { signal: scope.signal } : {}),
    });
}

export async function watchWorkspaceSyncStatuses(
    input: WorkspaceSyncControllerScope & WorkspaceSyncStatusWatchRequestV1,
): Promise<WorkspaceSyncStatusWatchResultV1> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_WATCH;
    const payload = WorkspaceSyncStatusWatchRequestV1Schema.parse({
        ...(input.sinceRevision === undefined ? {} : { sinceRevision: input.sinceRevision }),
        ...(input.relationshipIds === undefined ? {} : { relationshipIds: input.relationshipIds }),
    });
    const parsed = WorkspaceSyncStatusWatchResultV1Schema.safeParse(
        await callWorkspaceSync(input, method, payload),
    );
    if (!parsed.success) unsupported(method);
    if (parsed.data.changed && parsed.data.snapshot.statuses.some(status => status.controllerMachineId !== input.controllerMachineId)) {
        unsupported(method);
    }
    return parsed.data;
}

export async function inspectWorkspaceSyncLegacyState(
    scope: WorkspaceSyncControllerScope,
): Promise<WorkspaceSyncLegacyStateInspectionV1> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_LEGACY_INSPECT;
    const parsed = WorkspaceSyncLegacyStateInspectionV1Schema.safeParse(
        await callWorkspaceSync(scope, method, {}),
    );
    return parsed.success ? parsed.data : unsupported(method);
}

export async function getWorkspaceSyncStatus(
    scope: WorkspaceSyncRelationshipScope,
): Promise<WorkspaceSyncStatusV1 | null> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_GET;
    const payload = WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: scope.relationshipId });
    const record = strictRecord(await callWorkspaceSync(scope, method, payload), ['status'], method);
    if (record.status === null) return null;
    const parsed = WorkspaceSyncStatusV1Schema.safeParse(record.status);
    return parsed.success ? parsed.data : unsupported(method);
}

export async function flushWorkspaceSyncRelationship(
    scope: WorkspaceSyncRelationshipScope,
): Promise<WorkspaceSyncStatusV1> {
    return await runRelationshipCommand(scope, RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH);
}

export async function disableWorkspaceSyncRelationship(
    scope: WorkspaceSyncRelationshipScope,
): Promise<void> {
    await runRelationshipLifecycleCommand(scope, RPC_METHODS.DAEMON_WORKSPACE_SYNC_PAUSE);
}

export async function enableWorkspaceSyncRelationship(
    scope: WorkspaceSyncRelationshipScope,
): Promise<void> {
    await runRelationshipLifecycleCommand(scope, RPC_METHODS.DAEMON_WORKSPACE_SYNC_RESUME);
}

export async function terminatePersistedWorkspaceSyncRelationship(
    scope: WorkspaceSyncRelationshipScope,
): Promise<WorkspaceSyncRelationshipTerminateRpcResultV1> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_TERMINATE;
    const payload = WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: scope.relationshipId });
    const parsed = WorkspaceSyncRelationshipTerminateRpcResultV1Schema.safeParse(await callWorkspaceSync(scope, method, payload));
    return parsed.success ? parsed.data : unsupported(method);
}

export async function listWorkspaceSyncConflicts(
    scope: WorkspaceSyncRelationshipScope & Readonly<{ cursor?: string; limit?: number }>,
): Promise<WorkspaceSyncConflictPageV1> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST;
    const payload = WorkspaceSyncConflictPageRequestV1Schema.parse({
        relationshipId: scope.relationshipId,
        ...(scope.cursor ? { cursor: scope.cursor } : {}),
        limit: scope.limit ?? 100,
    });
    const parsed = WorkspaceSyncConflictPageV1Schema.safeParse(await executeWorkspaceSyncRead(scope,
        'workspace.sync.conflicts.list', { controllerMachineId: scope.controllerMachineId, ...payload }));
    return parsed.success ? parsed.data : unsupported(method);
}

export async function inspectWorkspaceSyncConflict(
    input: WorkspaceSyncControllerScope & Readonly<{ request: WorkspaceSyncConflictInspectRpcRequestV1 }>,
): Promise<WorkspaceSyncConflictInspectRpcResultV1> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT;
    const request = WorkspaceSyncConflictInspectRpcRequestV1Schema.parse(input.request);
    const parsed = WorkspaceSyncConflictInspectRpcResultV1Schema.safeParse(await executeWorkspaceSyncRead(input,
        'workspace.sync.conflict.inspect', { controllerMachineId: input.controllerMachineId, ...request }));
    return parsed.success ? parsed.data : unsupported(method);
}

/**
 * The one choice of road for a change to a Sync link. A computer somebody shared acts in this person's name, so their signed
 * request goes to it, with the link's own rows when only this device can open them. Null for an own computer.
 */
export async function changeSyncOnSharedController(actionId: ActionId, input: Readonly<{ controllerMachineId: string }>,
    context: ActionExecutorContext | undefined, signal: AbortSignal | undefined): Promise<Readonly<{ result: unknown }> | null> {
    const { serverId, runtimeAccountId: accountId } = context ?? {};
    const { createUiAccountAction, isUiAccountActionForeignMachine } = await import('@/sync/ops/actions/accountActionDeps');
    if (!context || !serverId || !accountId || !isUiAccountActionForeignMachine({ serverId, accountId }, input.controllerMachineId)) return null;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId, signal);
    try {
        // The person's own press, or a proposal they approved, goes out as their own request; anything else as whoever asked.
        // This Action's request id is the approval's, so the reviewed request is named by its own id.
        const decided = hasPresentUserActionConsentV1(actionId, input,
            { ...context, actionRequestId: context.presentUserApproval?.requestId ?? context.actionRequestId });
        const result = await createUiAccountAction({ account })({ actionId, input, ...(signal ? { signal } : {}),
            context: { ...context, ...(decided ? { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const : {}), externalActionTarget: { kind: 'machine', machineId: input.controllerMachineId } } });
        const failure = ActionExecuteFailureSchema.safeParse(result);
        if (failure.success) throw createActionExecuteFailureError(failure.data);
        return { result };
    } finally {
        account.dispose();
    }
}

/**
 * The delivery of a settlement to the computer that keeps the link, own or shared. When no person decided, a shared one
 * asks first, or starts at once if this person allowed that; its answer is passed on.
 */
export async function settleWorkspaceSyncConflict({ actionReceiptId, input, context, signal, accountId }: Readonly<{
    actionReceiptId: string; input: WorkspaceSyncConflictResolutionV1; context?: ActionExecutorContext; signal?: AbortSignal; accountId?: string;
}>): Promise<WorkspaceSyncConflictResolutionResultV1 | ActionApprovalRequestCreatedResult | ActionOperationAcceptedResult> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE;
    const shared = await changeSyncOnSharedController('workspace.sync.conflict.resolve', input, context, signal);
    const raw = shared ? shared.result : await callWorkspaceSync({ controllerMachineId: input.controllerMachineId, serverId: context?.serverId,
        ...(accountId ? { accountId } : {}), ...(signal ? { signal } : {}) }, method, { actionReceiptId, actionInput: input });
    const canonical = WorkspaceSyncConflictResolutionResultV1Schema.safeParse(raw);
    if (canonical.success) return canonical.data;
    if (!shared) return unsupported(method);
    const asked = ActionApprovalRequestCreatedResultSchema.safeParse(raw);
    if (asked.success) return asked.data;
    const started = ActionOperationAcceptedResultSchema.safeParse(raw);
    return started.success ? started.data : unsupported(method);
}

/**
 * Present-user adapter for the workspace conflict resolution Action. The
 * private daemon RPC is subordinate to the confirmed Action receipt.
 */
export async function resolveWorkspaceSyncConflict(
    input: WorkspaceSyncControllerScope & Readonly<{
        request: WorkspaceSyncConflictResolutionV1;
        onPhase?: (phase: 'requesting_approval' | 'applying') => void;
    }>,
): Promise<WorkspaceSyncConflictResolutionResultV1> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE;
    const actionInput = WorkspaceSyncConflictResolveActionInputV1Schema.parse(input.request);
    if (actionInput.controllerMachineId !== input.controllerMachineId) unsupported(method);
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    let subordinateRpcFailure: unknown = null;
    const executor = createDefaultActionExecutor({
        workspaceSyncConflictResolve: async ({ actionReceiptId, input: approvedInput, context, signal }) => {
            input.onPhase?.('applying');
            try {
                return await settleWorkspaceSyncConflict({ actionReceiptId, input: approvedInput, context, signal: signal ?? input.signal,
                    ...(input.accountId ? { accountId: input.accountId } : {}) });
            } catch (error) {
                subordinateRpcFailure = error;
                throw error;
            }
        },
    });
    input.onPhase?.('requesting_approval');
    const requested = await executor.execute('workspace.sync.conflict.resolve', actionInput, {
        serverId: input.serverId ?? undefined,
        surface: 'ui',
        actionRequestId: randomUUID(),
        signal: input.signal,
    });
    if (!requested.ok) throw createActionExecuteFailureError(requested);
    const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(requested.result);
    if (!approval.success) {
        return WorkspaceSyncConflictResolutionResultV1Schema.parse(requested.result);
    }
    const decided = await executor.execute('approval.request.decide', {
        artifactId: approval.data.artifactId,
        decision: 'approve',
    }, { serverId: input.serverId ?? undefined, surface: 'ui', signal: input.signal });
    if (!decided.ok) throw createActionExecuteFailureError(decided);
    return parseApprovedWorkspaceSyncConflictResult(decided.result, method, subordinateRpcFailure);
}

export async function readWorkspaceSyncFile(
    input: WorkspaceSyncControllerScope & Readonly<{ request: ReadWorkspaceSyncFileV1 }>,
): Promise<ReadWorkspaceSyncFileResultV1> {
    const method = RPC_METHODS.DAEMON_WORKSPACE_SYNC_FILE_READ;
    const payload = ReadWorkspaceSyncFileV1Schema.parse(input.request);
    const parsed = ReadWorkspaceSyncFileResultV1Schema.safeParse(await callWorkspaceSync(input, method, payload));
    return parsed.success ? parsed.data : unsupported(method);
}
