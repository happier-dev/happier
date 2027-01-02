import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SessionMemberStartConfirmationV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionMemberStartResultV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { randomUUID } from 'node:crypto';
import { SessionActionConfirmationResponseTargetV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { SessionInputSourceSessionV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorDeps } from '@happier-dev/protocol';

import { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { createPermissionRequestCoordinator } from '@/agent/permissions/permissionRequestCoordinator';
import { HAPPIER_ACTION_REQUEST_SOURCE } from '@/agent/permissions/requestKind';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { logger } from '@/ui/logger';
import { deepEqual, hashObject } from '@/utils/deterministicJson';

const RESPONSE_TARGET_KIND = 'happier_action_confirmation_v1';
const SessionActionResponseTargetSchema = lazyZodSchema(() => SessionActionConfirmationResponseTargetV1Schema);

type Confirmation = NonNullable<ActionExecutorDeps['sessionActionConfirmation']>;
type ConfirmationRequest = Parameters<Confirmation>[0];
type Decision = Omit<NonNullable<Awaited<ReturnType<Confirmation>>>, 'isCurrent'>;

export type SessionActionConfirmationRuntimeBinding = Readonly<{
    turnId: string;
    /** The existing runtime-owned signal, retained across individual MCP requests. */
    lifetimeSignal: AbortSignal;
    /** Re-read the actual runtime occurrence and its currently admitted turn. */
    isCurrent: () => boolean;
    /** Exact Run occurrence supplied by the host's existing occurrence owner. */
    run?: Readonly<{ runId: string; occurrenceId: string; sidechainId: string }>;
}>;

function cancelSessionActionConfirmations(store: AgentStateRequestStore): Promise<void> {
    return store.cancelRequestsBySource({
        source: HAPPIER_ACTION_REQUEST_SOURCE,
        reason: 'Action continuation unavailable; retry the operation explicitly',
        decision: 'abort',
        requestIds: [],
    });
}

/** A process restart cannot restore an in-memory Action continuation. */
export function createSessionActionConfirmationRecovery(store: AgentStateRequestStore): () => Promise<void> {
    let retirement: Promise<void> | undefined;
    // Confirmation waits for this operation before creating any new continuation.
    const recover = () => retirement ??= cancelSessionActionConfirmations(store).catch(error => {
        retirement = undefined;
        throw error;
    });
    void recover().catch(error => {
        logger.debug('[API] Failed to retire recovered Action confirmations', { error: serializeAxiosErrorForLog(error) });
    });
    return recover;
}

/** One adapter per SessionClient lifetime; the permission store remains the decision owner. */
export function createSessionActionConfirmationAdapter(params: Readonly<{
    sessionId: string;
    store: AgentStateRequestStore;
    sessionSignal: AbortSignal;
    getAuthenticatedAccountId: () => Promise<string | null>;
    recover?: () => Promise<void>;
}>) {
    const coordinator = createPermissionRequestCoordinator<Decision>({ store: params.store });
    let disposed = false;

    const recover = params.recover ?? createSessionActionConfirmationRecovery(params.store);
    const unregister = params.store.registerResponseTargetHandler(RESPONSE_TARGET_KIND, async (dispatch) => {
        const target = SessionActionResponseTargetSchema.safeParse(dispatch.responseTarget);
        const context = coordinator.getResponseContext(dispatch.requestId);
        if (
            disposed
            || !target.success
            || target.data.requestId !== dispatch.requestId
            || target.data.sessionId !== params.sessionId
            || !context
            || context.source !== HAPPIER_ACTION_REQUEST_SOURCE
            || !deepEqual(context.responseTarget, target.data)
        ) return false;
        const completed = dispatch.completedRequest;
        const decision: Decision['decision'] | null = completed.status === 'approved' && completed.decision === 'approved'
            ? 'approve'
            : completed.status === 'denied' && (completed.decision === 'denied' || completed.decision === 'abort')
                ? 'reject'
                : completed.status === 'canceled'
                    ? 'canceled'
                    : null;
        if (!decision) return false;
        const result = target.data.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
            ? SessionMemberStartResultV1Schema.safeParse(completed.memberStartResult).data : undefined;
        return await coordinator.handleResponse({
            requestId: dispatch.requestId,
            buildCompletion: () => ({
                result: { decision, ...(result ? { memberStartResult: result } : {}) },
                completedRequest: {
                    ...(result ? { memberStartResult: result } : {}),
                    status: String(completed.status),
                    ...(typeof completed.decision === 'string' ? { decision: completed.decision } : {}),
                },
            }),
        });
    });

    return {
        async confirm(
            request: ConfirmationRequest,
            binding: SessionActionConfirmationRuntimeBinding | null,
        ): ReturnType<Confirmation> {
            await recover();
            const unavailable = { decision: 'canceled' as const, isCurrent: () => false };
            const source = SessionInputSourceSessionV1Schema.safeParse(request.context.sessionInputSource);
            const memberStart = request.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && !binding?.run
                && SessionMemberStartConfirmationV1Schema.safeParse(request.preview).success;
            if (
                disposed || !binding || !binding.isCurrent() || binding.lifetimeSignal.aborted || params.sessionSignal.aborted
                || !source.success || source.data.sourceSessionId !== params.sessionId
                || source.data.sourceTurnId !== binding.turnId
                || request.sessionId !== params.sessionId
                || request.context.defaultSessionId !== params.sessionId
                || request.context.surface !== 'agent'
                || request.context.authority !== 'account_automation'
                || (!memberStart && resolveActionExecutionPlacementForInput(getActionSpec(request.actionId), request.input,
                    request.context.actionCaller, request.context.surface) !== 'session')
            ) return unavailable;
            const runtimeAccountId = await params.getAuthenticatedAccountId();
            if (!runtimeAccountId) return unavailable;
            const signal = AbortSignal.any([
                params.sessionSignal,
                binding.lifetimeSignal,
                ...(request.context.signal ? [request.context.signal] : []),
            ]);
            if (signal.aborted || disposed || !binding.isCurrent()) return unavailable;
            const target = SessionActionResponseTargetSchema.parse({
                kind: RESPONSE_TARGET_KIND,
                requestId: `action:${randomUUID()}`,
                actionId: request.actionId,
                inputDigestV1: `sha256:${hashObject(request.input, { undefinedBehavior: 'throw' })}`,
                runtimeAccountId,
                sessionId: params.sessionId,
                turnId: binding.turnId,
                ...(binding.run ? { run: binding.run } : {}),
            });
            const isCurrent = async () => await params.getAuthenticatedAccountId() === runtimeAccountId
                && !disposed && !signal.aborted && binding.isCurrent();
            try {
                const decision = await coordinator.requestDecision({
                    requestId: target.requestId,
                    toolName: 'Happier Action confirmation',
                    kind: 'user_action',
                    toolInput: { actionId: target.actionId, preview: request.preview, sessionId: target.sessionId, turnId: target.turnId },
                    source: HAPPIER_ACTION_REQUEST_SOURCE,
                    turnId: target.turnId,
                    ...(target.run ? { sidechainId: target.run.sidechainId } : {}),
                    responseTarget: target,
                }, { signal });
                return { ...decision, isCurrent };
            } catch (error) {
                if (signal.aborted || disposed) return unavailable;
                throw error;
            }
        },
        async dispose(): Promise<void> {
            if (disposed) return;
            disposed = true;
            unregister();
            try {
                await recover();
                await cancelSessionActionConfirmations(params.store);
            } finally {
                for (const context of coordinator.listResponseContexts()) {
                    coordinator.cancelRequest(context.requestId, 'Action continuation unavailable');
                }
            }
        },
    };
}
