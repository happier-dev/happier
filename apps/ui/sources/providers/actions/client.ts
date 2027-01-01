import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { safeParse, type z } from 'zod/mini';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PROVIDER_ACTION_INPUT_SCHEMAS_V1, PROVIDER_ACTION_OUTPUT_SCHEMAS_V1 as outputs, PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1,
    PROVIDER_MODEL_SETTINGS_ACTION_ID_BY_OPERATION_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { ProviderBatchRequestV1Schema, ProviderBatchResultV1Schema } from '@happier-dev/protocol/providers/contributions';
import { createProviderErrorV1, ProviderErrorV1Schema, providerErrorFromRpcFailure } from '@happier-dev/protocol/providers/errors';
import { DaemonProviderBindingStatusResponseV1Schema, DaemonProviderProfileMigrationPreviewResponseV1Schema, DaemonProviderProfileMigrationConfirmResponseV1Schema,
    DaemonProviderProfileMigrationConflictConfirmResponseV1Schema, DaemonProviderConnectionViewV1Schema, DaemonProviderModelProjectionResponseV1Schema,
    type DaemonProviderConnectionViewV1, type DaemonProviderModelProjectionResponseV1 } from '@happier-dev/protocol/rpc/providers';
import { createLazyDefaultActionExecutor as createDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resumeActionExecutionResult, type ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ProviderActionPendingApprovalError } from './ProviderActionPendingApprovalError';
import { resolvePickedAccountModelsMachineId } from './pickedAccountModelsMachine';
export { ProviderActionPendingApprovalError } from './ProviderActionPendingApprovalError';
export { providerErrorFromRpcFailure } from '@/providers/rpc/client';

type IncumbentClient = typeof import('@/providers/rpc/client');
type InvocationScope = Readonly<{ serverId: string | null; accountId?: string; signal?: AbortSignal; onDispatched?: () => void }>;
type ModelProjection = Extract<DaemonProviderModelProjectionResponseV1, { status: 'success' }>;
type ModelProjectionSource = Readonly<{ connectionId: string }>
    | Readonly<{ connectedAccountTarget: NonNullable<ModelProjection['groups'][number]['connectedAccountTarget']> }>;
export type ProviderModelProjectionObservation = Readonly<{
    /** `null` announces the accounts still being read; it carries no source's answer. */
    source: ModelProjectionSource | null;
    projection: ModelProjection;
}>;
export type ProviderReadObservationOptions = Readonly<{
    onConnectionObserved?: (view: DaemonProviderConnectionViewV1) => void;
    onModelProjectionObserved?: (observation: ProviderModelProjectionObservation) => void;
}>;
export type ProviderActionApprovalOptions = Pick<UiActionOperation, 'confirmed' | 'presentUserConfirmation'> & Pick<ActionExecutorContext, 'interactivePresentation'> & ProviderReadObservationOptions & Readonly<{
    scope: ServerAccountScope;
    signal: AbortSignal;
    onApprovalPending: (registration: ActionApprovalRegistration) => void;
    /** Retains only this mounted invocation, without changing Action approval policy. */
    retainInvocationSignal?: AbortSignal;
}>;
type ProviderActionMethod<Name extends keyof IncumbentClient> = IncumbentClient[Name] extends (input: infer Input) => Promise<infer Output>
    ? (input: Input, approval?: ProviderActionApprovalOptions) => Promise<Output> : never;

async function invoke<TSchema extends z.core.$ZodType>(actionId: ActionId, input: unknown,
    schema: TSchema, scope: InvocationScope & Readonly<{ onReadUpdate?: (value: unknown) => void }>, approvalOptions?: ProviderActionApprovalOptions,
): Promise<z.output<TSchema>> {
    if (approvalOptions && (scope.serverId && !areServerProfileIdentifiersEquivalent(scope.serverId, approvalOptions.scope.serverId)
        || scope.accountId && scope.accountId !== approvalOptions.scope.accountId)) {
        throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    }
    const merged = mergeAbortSignals([scope.signal, approvalOptions?.signal, approvalOptions?.retainInvocationSignal]);
    const signal = merged.signal;
    try {
        // The dispatch owner preserves acknowledged mutations after Account retirement.
        // Only the deferred Artifact follower may race the caller's local interest.
        const executor = createDefaultActionExecutor({ onProviderRpcDispatched: scope.onDispatched,
            onProviderRpcReadUpdate: scope.onReadUpdate,
            ...(approvalOptions?.retainInvocationSignal && signal ? {
                hostActionApprovalLifetime: { actionId, signal, surface: 'ui' as const },
                // The blocking executor owns the result; this registration only
                // presents its Artifact and retires with the mounted invocation.
                onBlockingApprovalPending: pending => approvalOptions.onApprovalPending({
                    ...pending, scope: approvalOptions.scope, refreshAfterExecution: false,
                    onExecuted: async () => 'consumed',
                }),
            } : {}),
        });
        const result = await (approvalOptions?.confirmed ? executor.executeConfirmed : executor.execute)(actionId, input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            ...(approvalOptions?.interactivePresentation ? { interactivePresentation: approvalOptions.interactivePresentation } : {}),
            ...(approvalOptions?.presentUserConfirmation ? { presentUserConfirmation: approvalOptions.presentUserConfirmation } : {}),
            ...(scope.serverId || approvalOptions?.scope.serverId ? { serverId: scope.serverId ?? approvalOptions?.scope.serverId } : {}),
            ...(scope.accountId || approvalOptions?.scope.accountId ? { expectedAccountId: scope.accountId ?? approvalOptions?.scope.accountId } : {}),
            ...(signal ? { signal } : {}),
        });
        if (!result.ok) throw actionFailure(result);
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        if (approval.success && !approvalOptions) throw new ProviderActionPendingApprovalError(approval.data);
        const settlement = approvalOptions ? await resumeActionExecutionResult({
            result, actionId, actionInput: input, scope: approvalOptions.scope, signal,
            onApprovalPending: approvalOptions.onApprovalPending,
        }) : result;
        if (!settlement.ok) throw actionFailure(settlement);
        const parsed = safeParse(schema, settlement.result);
        if (parsed.success) return parsed.data;
        throw getActionSpec(actionId).sideEffectClass === 'read'
            ? createProviderErrorV1('provider_rpc_response_invalid') : parsed.error;
    } catch (caught) {
        // A declined approval is the person's decision, not a Provider failure: its code survives for the caller.
        if (getActionSpec(actionId).sideEffectClass !== 'read'
            || (caught as { code?: unknown } | null)?.code === 'action_interactive_review_required'
            || isActionApprovalDeclinedErrorCode((caught as { code?: unknown } | null)?.code)
            || caught instanceof ProviderActionPendingApprovalError
            || ProviderErrorV1Schema.safeParse(caught).success) throw caught;
        throw providerErrorFromRpcFailure(caught);
    } finally {
        merged.dispose();
    }
}
function actionFailure(result: ActionExecuteFailure): unknown {
    const provider = ProviderErrorV1Schema.safeParse(result.details);
    return provider.success ? providerErrorFromRpcFailure(result)
        : createActionExecuteFailureError(result);
}

// UI callers supply schema inputs; the Action executor owns parsing and branded output.
type ProviderActionInput<Id extends keyof typeof PROVIDER_ACTION_INPUT_SCHEMAS_V1> = z.input<(typeof PROVIDER_ACTION_INPUT_SCHEMAS_V1)[Id]>;
type ProviderDescribeOutput = z.output<(typeof outputs)['providers.connections.describe']>;
/** The App picks the Action by its operation, so the operation stays named where the Action itself has a default for it. */
type WithOperation<T> = T extends { action?: infer TOperation } ? T & Readonly<{ action: Exclude<TOperation, undefined> }> : never;
export type ProviderConnectionActionInputV1 = WithOperation<ProviderActionInput<(typeof PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1)[keyof typeof PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1]>>;
export type ProviderModelSettingsActionInputV1 = ProviderActionInput<(typeof PROVIDER_MODEL_SETTINGS_ACTION_ID_BY_OPERATION_V1)[keyof typeof PROVIDER_MODEL_SETTINGS_ACTION_ID_BY_OPERATION_V1]>;

export function runProviderBatch(params: InvocationScope & Readonly<{ input: z.input<typeof ProviderBatchRequestV1Schema> }>,
    approval?: ProviderActionApprovalOptions) {
    return invoke(PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1[params.input.batch.operation], params.input, ProviderBatchResultV1Schema, params, approval);
}

type DescribeFlight = {
    key: string;
    controller: AbortController;
    promise: Promise<ProviderDescribeOutput>;
    waiters: number;
    dispatched: boolean;
    dispatchedListeners: Set<() => void>;
    connectionListeners: Set<NonNullable<ProviderReadObservationOptions['onConnectionObserved']>>;
    approvalPendingListeners: Set<(registration: ActionApprovalRegistration) => void>;
};
const inFlightDescribeFlights = new Map<string, DescribeFlight>();

function describeAbortError(signal: AbortSignal): unknown {
    return signal.reason ?? Object.assign(new Error('Provider connections describe aborted'), { name: 'AbortError' });
}

function attachToDescribeFlight(
    flight: DescribeFlight,
    borrower: Pick<ProviderReadObservationOptions, 'onConnectionObserved'> & Readonly<{
        signal?: AbortSignal;
        onDispatched?: () => void;
        onApprovalPending?: (registration: ActionApprovalRegistration) => void;
    }>,
): Promise<ProviderDescribeOutput> {
    if (borrower.signal?.aborted) return Promise.reject(describeAbortError(borrower.signal));
    flight.waiters += 1;
    if (borrower.onDispatched) {
        if (flight.dispatched) borrower.onDispatched();
        else flight.dispatchedListeners.add(borrower.onDispatched);
    }
    if (borrower.onApprovalPending) flight.approvalPendingListeners.add(borrower.onApprovalPending);
    if (borrower.onConnectionObserved) flight.connectionListeners.add(borrower.onConnectionObserved);
    return new Promise<ProviderDescribeOutput>((resolve, reject) => {
        let settled = false;
        const detach = () => {
            if (settled) return;
            settled = true;
            if (borrower.onDispatched) flight.dispatchedListeners.delete(borrower.onDispatched);
            if (borrower.onApprovalPending) flight.approvalPendingListeners.delete(borrower.onApprovalPending);
            if (borrower.onConnectionObserved) flight.connectionListeners.delete(borrower.onConnectionObserved);
            borrower.signal?.removeEventListener('abort', onAbort);
            flight.waiters -= 1;
            if (flight.waiters <= 0) {
                if (inFlightDescribeFlights.get(flight.key) === flight) inFlightDescribeFlights.delete(flight.key);
                flight.controller.abort();
            }
        };
        const onAbort = () => {
            if (settled || !borrower.signal) return;
            const reason = describeAbortError(borrower.signal);
            detach();
            reject(reason);
        };
        borrower.signal?.addEventListener('abort', onAbort, { once: true });
        flight.promise.then(
            value => { detach(); resolve(value); },
            error => { detach(); reject(error); },
        );
    });
}

function startDescribeFlight(
    key: string,
    request: ProviderActionInput<'providers.connections.describe'>,
    serverId: string | null,
    accountId: string,
    approval: ProviderActionApprovalOptions | undefined,
): DescribeFlight {
    const controller = new AbortController();
    const dispatchedListeners = new Set<() => void>();
    const approvalPendingListeners = new Set<(registration: ActionApprovalRegistration) => void>();
    const flight: DescribeFlight = {
        key,
        controller,
        promise: Promise.resolve() as unknown as Promise<ProviderDescribeOutput>,
        waiters: 0,
        dispatched: false,
        dispatchedListeners,
        connectionListeners: new Set(),
        approvalPendingListeners,
    };
    const sharedApproval: ProviderActionApprovalOptions | undefined = approval
        ? {
            ...approval,
            signal: controller.signal,
            onApprovalPending: registration => {
                for (const listener of [...approvalPendingListeners]) listener(registration);
            },
        }
        : undefined;
    // Register before invoking so concurrent same-tick callers join synchronously.
    inFlightDescribeFlights.set(key, flight);
    flight.promise = invoke(
        'providers.connections.describe',
        request,
        outputs['providers.connections.describe'],
        {
            serverId,
            accountId,
            signal: controller.signal,
            ...(approval?.onConnectionObserved ? { onReadUpdate: raw => {
                const parsed = DaemonProviderConnectionViewV1Schema.safeParse(raw);
                if (parsed.success) for (const listener of flight.connectionListeners) listener(parsed.data);
            } } : {}),
            onDispatched: () => {
                flight.dispatched = true;
                for (const listener of [...dispatchedListeners]) listener();
                dispatchedListeners.clear();
            },
        },
        sharedApproval,
    ).finally(() => {
        if (inFlightDescribeFlights.get(key) === flight) inFlightDescribeFlights.delete(key);
    });
    // Prevent unhandled rejections if every borrower aborts before the physical promise settles.
    void flight.promise.catch(() => {});
    return flight;
}

/**
 * Pure in-flight coalescing for identical and rail-collection -> detail `providers.connections.describe`
 * reads within the exact same `(serverId, accountId, machineId, interactivePresentation)` scope.
 * Never caches after settlement; Refresh always issues a fresh live read.
 */
export const describeProviderConnections = async (input: ProviderActionInput<'providers.connections.describe'> & InvocationScope, approval?: ProviderActionApprovalOptions) => {
    const { serverId, signal, accountId, onDispatched, ...request } = input;
    const onConnectionObserved = request.connectionId === undefined ? approval?.onConnectionObserved : undefined;
    if (approval && (serverId && !areServerProfileIdentifiersEquivalent(serverId, approval.scope.serverId)
        || accountId && accountId !== approval.scope.accountId)) {
        throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
    }
    const resolvedServerId = approval?.scope.serverId ?? serverId ?? null;
    const resolvedAccountId = accountId ?? approval?.scope.accountId ?? null;
    const canCoalesce = Boolean(resolvedServerId)
        && Boolean(resolvedAccountId)
        && request.authoringPreview === undefined
        && approval?.confirmed !== true
        && approval?.retainInvocationSignal === undefined;
    if (!canCoalesce || !resolvedServerId || !resolvedAccountId) {
        return invoke('providers.connections.describe', request, outputs['providers.connections.describe'], {
            serverId, signal, accountId, onDispatched, ...(onConnectionObserved ? { onReadUpdate: raw => {
                const parsed = DaemonProviderConnectionViewV1Schema.safeParse(raw);
                if (parsed.success) onConnectionObserved(parsed.data);
            } } : {}),
        }, approval);
    }
    const merged = mergeAbortSignals([signal, approval?.signal]);
    const borrowerSignal = merged.signal;
    try {
        if (borrowerSignal?.aborted) throw describeAbortError(borrowerSignal);
        const partitionKey = JSON.stringify([
            resolvedServerId,
            resolvedAccountId,
            request.machineId,
            approval?.interactivePresentation ?? null,
        ]);
        const connectionId = request.connectionId;
        const exactKey = JSON.stringify([partitionKey, connectionId ?? null]);
        const collectionKey = JSON.stringify([partitionKey, null]);

        let flight = inFlightDescribeFlights.get(exactKey);
        if ((!flight || flight.controller.signal.aborted) && connectionId !== undefined) {
            const collection = inFlightDescribeFlights.get(collectionKey);
            if (collection && !collection.controller.signal.aborted) {
                const shared = await attachToDescribeFlight(collection, {
                    signal: borrowerSignal,
                    onDispatched,
                    onApprovalPending: approval?.onApprovalPending,
                }).catch((error: unknown) => {
                    const refusal = ProviderErrorV1Schema.safeParse(error);
                    if (!refusal.success || refusal.data.failureCause?.errorCode !== PAIRING_CONTENT_RELINK_REQUIRED) throw error;
                    // The collection needs Account credentials. A saved detail can use its own installation seal.
                    return null;
                });
                if (shared?.status === 'success') {
                    const matched = shared.connections.find(row => row.connectionId === connectionId);
                    if (matched) {
                        return { ...shared, connections: [matched], deletedConnection: null };
                    }
                }
                if (borrowerSignal?.aborted) throw describeAbortError(borrowerSignal);
                // Borrowers whose collection could not answer still share the exact request.
                flight = inFlightDescribeFlights.get(exactKey);
            }
        }
        if (!flight || flight.controller.signal.aborted) {
            flight = startDescribeFlight(exactKey, request, serverId, resolvedAccountId, approval);
        }
        return await attachToDescribeFlight(flight, {
            signal: borrowerSignal,
            onDispatched,
            onApprovalPending: approval?.onApprovalPending,
            onConnectionObserved,
        });
    } finally {
        merged.dispose();
    }
};
export const mutateProviderConnection = (input: Readonly<{ serverId: string | null; request: ProviderConnectionActionInputV1 }>, approval?: ProviderActionApprovalOptions) => invoke(
    PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1[input.request.action], input.request,
    outputs['providers.connections.update'], input, approval,
);
type SavedProviderProbeInput = Exclude<ProviderActionInput<'providers.probe'>, { kind: 'draft' }>;
export const probeProviderConnection = async (
    input: SavedProviderProbeInput & Pick<InvocationScope, 'serverId'>,
    approval?: ProviderActionApprovalOptions,
) => {
    const { serverId, ...request } = input;
    return invoke('providers.probe', request, outputs['providers.probe'], { serverId }, approval);
};
export const refreshProviderConnectionUsage = async (
    input: ProviderActionInput<'providers.usage.refresh'> & InvocationScope,
    approval?: ProviderActionApprovalOptions,
) => {
    const { serverId, signal, accountId, onDispatched, ...request } = input;
    return invoke('providers.usage.refresh', request, outputs['providers.usage.refresh'],
        { serverId, signal, accountId, onDispatched }, approval);
};
export const probeProviderDraft: ProviderActionMethod<'probeProviderDraft'> = async (input, approval) => {
    const { serverId, ...request } = input;
    return invoke('providers.probe', { kind: 'draft', ...request }, outputs['providers.probe'], { serverId }, approval);
};
export const describeProviderModels = async (input: ProviderActionInput<'providers.models.projection' | 'providers.models.refresh'> & Readonly<{ serverId: string | null }>, approval?: ProviderActionApprovalOptions) => {
    const { serverId, ...request } = input;
    const id = input.forceRefresh ? 'providers.models.refresh' : 'providers.models.projection';
    const listsAccountSources = ('connectedServices' in input && input.connectedServices !== undefined)
        || ('includeSavedConnections' in input && input.includeSavedConnections === true);
    const listed = input.machineId && listsAccountSources
        ? { ...request, machineId: resolvePickedAccountModelsMachineId(serverId, input.machineId, approval?.scope) } : request;
    const onModelProjectionObserved = approval?.onModelProjectionObserved;
    const result = await invoke(id, listed, outputs[id], { serverId,
        ...(onModelProjectionObserved ? { onReadUpdate: raw => {
            const parsed = DaemonProviderModelProjectionResponseV1Schema.safeParse(raw);
            if (!parsed.success || parsed.data.status !== 'success') return;
            const projection = parsed.data;
            if (!('agentTargetKey' in request) || projection.agentTargetKey !== request.agentTargetKey) return;
            const connectedAccountTarget = projection.groups[0]?.connectedAccountTarget
                ?? projection.refreshFailures?.[0]?.error.connectedAccountTarget;
            if (connectedAccountTarget) {
                if (projection.hiddenSources?.length
                    || projection.groups.some(group => !sameStrictJsonValue(group.connectedAccountTarget, connectedAccountTarget))
                    || projection.refreshFailures?.some(failure => !sameStrictJsonValue(failure.error.connectedAccountTarget, connectedAccountTarget))) return;
                onModelProjectionObserved({ source: { connectedAccountTarget }, projection });
                return;
            }
            if (projection.pendingAccountSources) {
                onModelProjectionObserved({ source: null, projection });
                return;
            }
            const connectionId = projection.groups[0]?.connectionId ?? projection.hiddenSources?.[0]?.connectionId
                ?? projection.refreshFailures?.[0]?.connectionId;
            if (!connectionId || projection.groups.some(group => group.connectedAccountTarget || group.connectionId !== connectionId)
                || projection.hiddenSources?.some(source => source.connectionId !== connectionId)
                || projection.refreshFailures?.some(failure => failure.error.connectedAccountTarget || failure.connectionId !== connectionId)) return;
            onModelProjectionObserved({ source: { connectionId }, projection });
        } } : {}),
    }, approval);
    if (result.status === 'success') {
        if ('connectionId' in result) throw createProviderErrorV1('provider_rpc_response_invalid');
        if ('teamCredentialResources' in input && input.teamCredentialResources !== undefined && result.teamCredentialResources === undefined) {
            throw createProviderErrorV1('provider_rpc_response_invalid', { ...(input.machineId ? { machineId: input.machineId } : {}) });
        }
    }
    return result;
};
export const refreshProviderConnectionModels = async (input: SavedProviderProbeInput & Pick<InvocationScope, 'serverId'>, approval?: ProviderActionApprovalOptions) => {
    const { serverId, ...request } = input;
    const result = await invoke('providers.models.refresh', { ...request, forceRefresh: true }, outputs['providers.models.refresh'], { serverId }, approval);
    if (result.status === 'success' && !('connectionId' in result)) throw createProviderErrorV1('provider_rpc_response_invalid');
    return result;
};
export const describeProviderConnectionModels = async (input: ProviderActionInput<'providers.models.list'> & Readonly<{ serverId: string | null }>, approval?: ProviderActionApprovalOptions) => {
    const { serverId, ...request } = input;
    return invoke('providers.models.list', request, outputs['providers.models.list'], { serverId }, approval);
};
export const loadProviderModel: ProviderActionMethod<'loadProviderModel'> = async (input, approval) => {
    const { serverId, signal, ...request } = input;
    return invoke('providers.models.load', { action: 'load', ...request }, outputs['providers.models.load'], { serverId, signal }, approval);
};
export function unloadProviderModel(input: Readonly<{
    serverId: string | null;
    machineId: string;
    connectionId: string;
    instanceId: string;
}>, approval?: ProviderActionApprovalOptions) {
    const { serverId, ...request } = input;
    return invoke('providers.models.unload', { action: 'unload', ...request }, outputs['providers.models.unload'], { serverId }, approval);
}

export const cancelProviderModelLoad: ProviderActionMethod<'cancelProviderModelLoad'> = async (input, approval) => {
    const { serverId, ...request } = input;
    return invoke('providers.models.cancel_load', { action: 'cancel', ...request }, outputs['providers.models.cancel_load'], { serverId }, approval);
};
export const mutateProviderModelSettings = (input: Readonly<{ serverId: string | null; request: ProviderModelSettingsActionInputV1 }>, approval?: ProviderActionApprovalOptions) => invoke(
    PROVIDER_MODEL_SETTINGS_ACTION_ID_BY_OPERATION_V1[input.request.action], input.request,
    outputs['providers.models.manual.add'], input, approval,
);
export function setProviderModelPickerVisibility(input: Readonly<{
    serverId: string | null; connectionId: string; shown: boolean | null;
}>, approval?: ProviderActionApprovalOptions) {
    const { serverId, connectionId, shown } = input;
    return invoke('providers.models.source_visibility.set', { action: 'setConnectionVisibility', connectionId, shown },
        outputs['providers.models.source_visibility.set'], { serverId }, approval);
}
export const setProviderDefaultModelSelection = async (input: ProviderActionInput<'providers.defaults.set'> & Readonly<{ serverId: string | null }>, approval?: ProviderActionApprovalOptions) => {
    const { serverId, ...request } = input;
    return invoke('providers.defaults.set', request, outputs['providers.defaults.set'], { serverId }, approval);
};
export const describeProviderBindingStatus: ProviderActionMethod<'describeProviderBindingStatus'> = (input, approval) => invoke(
    'providers.binding.status', input.request, DaemonProviderBindingStatusResponseV1Schema, input, approval,
);
// The Profile family already owns conversion. These adapters consume it instead of duplicating it.
export const previewLegacyProfileMigration: ProviderActionMethod<'previewLegacyProfileMigration'> = (input, approval) => invoke(
    'launch_profiles.legacy.preview', input.request, DaemonProviderProfileMigrationPreviewResponseV1Schema, input, approval,
);
export const confirmLegacyProfileMigration: ProviderActionMethod<'confirmLegacyProfileMigration'> = (input, approval) => invoke(
    'launch_profiles.legacy.convert', input.request, DaemonProviderProfileMigrationConfirmResponseV1Schema, input, approval,
);
export const confirmLegacyProfileMigrationConflict: ProviderActionMethod<'confirmLegacyProfileMigrationConflict'> = (input, approval) => invoke(
    'launch_profiles.legacy.resolve_conflict', input.request, DaemonProviderProfileMigrationConflictConfirmResponseV1Schema, input, approval,
);
