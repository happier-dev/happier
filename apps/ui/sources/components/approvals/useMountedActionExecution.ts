import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import { resumeActionExecutionResult, type ActionApprovalContinuation } from './actionApprovalContinuation';
import { useActionApprovalContinuation } from './useActionApprovalContinuation';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { isActionEffectResult } from '@/sync/domains/scope/actionAccountScopeError';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute, requireActionSuccess, type UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createAbortedSignal, mergeAbortSignals } from '@/utils/runtime/abortSignals';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { randomUUID } from '@/platform/randomUUID';

const onExecuted = () => {};
const retired = (requestId?: string | null): ActionExecuteResult => ({ ok: false,
    errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed', requestId: requestId ?? randomUUID(),
    details: { reason: 'client_account_scope_changed' } });
type MountedExecutorOptions = Omit<NonNullable<Parameters<typeof createFrontDoorActionExecute>[1]>, 'onBlockingApprovalPending'>;
type MountedOperation = UiActionOperation & Readonly<{ retainInvocation?: true; executorOptions?: MountedExecutorOptions;
    /** Deliver an input admission receipt to its durable draft owner after navigation. */
    retainEffectResult?: true;
    onApprovalPending?: () => void }>;

type MountedAccountLifetime = ServerAccountScopeLifetime & Pick<ServerCredentialAccountScopeBinding, 'onInvocationRetire'>;

export type SelectedTaskReturn = Readonly<{
    taskId: string;
    ownerAccountId: string;
    expectedVersion: number;
    returnVersion: number;
}>;

export type SelectedTaskReturnAcceptance = Readonly<{ item: SelectedTaskReturn; result: ActionExecuteResult }>;

function createMountedLifetime(targetKey: string, admittedLifetime: MountedAccountLifetime | null | undefined) {
    let active = true;
    let retirements: Set<() => void> | undefined;
    return {
        targetKey,
        admittedLifetime,
        isActive: () => active,
        cancel: () => {
            active = false;
            for (const retire of retirements ?? []) retire();
            retirements?.clear();
        },
        /**
         * An idle lifetime can take interest again after effect replay. Keep a
         * lifetime that admitted work withdrawn, including its captured callers.
         */
        resume: () => {
            if (retirements) return false;
            active = true;
            return true;
        },
        onRetire: (retire: () => void) => {
            if (!active) retire();
            else (retirements ??= new Set()).add(retire);
            return { dispose: () => { retirements?.delete(retire); } };
        },
    };
}

function createProjectionSignal(
    lifetime: ReturnType<typeof createMountedLifetime>,
    binding: MountedAccountLifetime | null,
): () => AbortSignal {
    let controller: AbortController | undefined;
    return () => {
        if (!lifetime.isActive() || (binding && !binding.isCurrent())) return createAbortedSignal();
        if (!controller) {
            const projection = new AbortController();
            controller = projection;
            const abort = () => projection.abort();
            const mounted = lifetime.onRetire(abort);
            const credential = binding?.onRetire(abort);
            const dispose = () => { mounted.dispose(); credential?.dispose(); };
            if (projection.signal.aborted) dispose();
            else projection.signal.addEventListener('abort', dispose, { once: true });
        }
        return controller.signal;
    };
}

const keepResult = (result: () => ActionExecuteResult): ActionExecuteResult => result();
const presentResult = (readResult: () => ActionExecuteResult, current: boolean): ActionExecuteResult | null => {
    if (!current) return null;
    const result = readResult();
    return result.ok || result.errorCode !== 'cancelled' ? result : null;
};

/** Reconnect a mounted author's original public Action to its typed approval result. */
export function useMountedActionExecution(scopeOrHome: ServerAccountScope | string | null | undefined,
    options?: Readonly<{ onApprovalPending?: (registration: ActionApprovalContinuation) => void; runner?: SystemTaskRunner;
        accountLifetime?: MountedAccountLifetime | null;
        /** Retain this mounted invocation's private operands/target across approval. */
        retainInvocation?: true;
        /** Existing local delivery ports; admission and approval presentation stay with this owner. */
        executorOptions?: MountedExecutorOptions;
    }>) {
    const admittedLifetime = options?.accountLifetime;
    const requestedHome = admittedLifetime === undefined
        ? (typeof scopeOrHome === 'string' ? scopeOrHome : scopeOrHome?.serverId) : admittedLifetime?.scope.serverId;
    const { binding: credentialBinding, resolution } = useServerCredentialAccountScopeBinding(
        admittedLifetime === undefined ? requestedHome : null,
    );
    const binding = admittedLifetime === undefined ? credentialBinding : admittedLifetime;
    const explicitScope = admittedLifetime === undefined
        ? (typeof scopeOrHome === 'string' ? null : scopeOrHome) : admittedLifetime?.scope;
    const scope = explicitScope ?? (admittedLifetime === undefined && typeof scopeOrHome === 'string' ? credentialBinding?.scope : null);
    const targetHome = normalizeCredentialScopeServerId(requestedHome);
    const targetKey = explicitScope
        ? `account:${serverAccountScopeKeySuffix({ ...explicitScope, serverId: targetHome })}` : `home:${targetHome}`;
    const [storedLifetime, setLifetime] = React.useState(() => createMountedLifetime(targetKey, admittedLifetime));
    const lifetime = storedLifetime.targetKey === targetKey && storedLifetime.admittedLifetime === admittedLifetime
        ? storedLifetime : createMountedLifetime(targetKey, admittedLifetime);
    if (storedLifetime !== lifetime) setLifetime(lifetime);
    // Whether the latest render drew this lifetime as withdrawn (a hidden retained surface rendered after cleanup).
    const drewWithdrawnRef = React.useRef(false);
    drewWithdrawnRef.current = !lifetime.isActive();
    const [, redraw] = React.useReducer((count: number) => count + 1, 0);
    React.useEffect(() => {
        // Effect replay restores interest only while the binding is current. An idle control resumes
        // the lifetime it has, so a revealed surface that drew nothing from the withdrawal renders nothing.
        if (!lifetime.isActive()) {
            if (!lifetime.resume()) {
                setLifetime(createMountedLifetime(targetKey, admittedLifetime));
                return;
            }
            if (drewWithdrawnRef.current) redraw();
        }
        return lifetime.cancel;
    }, [admittedLifetime, lifetime, targetKey]);
    const isCurrent = React.useCallback(() => Boolean(binding?.isCurrent()
        && areServerAccountScopesEqual(binding.scope, scope) && lifetime.isActive()), [binding, lifetime, scope]);
    const { cancel } = lifetime;
    const getSignal = React.useMemo(() => createProjectionSignal(lifetime, binding), [lifetime, binding]);
    // Invocation signals own custody. The Artifact reader resolves the current
    // exact credential independently of the awaiting invocation.
    const approval = useActionApprovalContinuation({ scopeKey: targetKey, serverId: targetHome, onExecuted });
    const presentBlockingApproval = React.useCallback((pending: Readonly<{
        artifactId: string; scope: ServerAccountScope; signal: AbortSignal;
    }>) => {
        if (!lifetime.isActive() || pending.signal.aborted) return;
        const registration: ActionApprovalContinuation = {
            artifactId: pending.artifactId, scope: pending.scope, signal: pending.signal,
            refreshAfterExecution: false, onExecuted: async () => 'ignored',
        };
        approval.requestApproval(registration);
        options?.onApprovalPending?.(registration);
    }, [approval.requestApproval, lifetime, options?.onApprovalPending]);
    // Preserve the existing default port's lazy executor reuse for ordinary single-Home controls.
    const frontDoor = React.useMemo(() => createFrontDoorActionExecute(undefined, {
        ...options?.executorOptions,
        homeRuntimeRunner: options?.runner ?? options?.executorOptions?.homeRuntimeRunner,
        onBlockingApprovalPending: pending => {
            if (pending.signal) presentBlockingApproval({ ...pending, signal: pending.signal });
        },
    }), [options?.executorOptions, options?.runner, presentBlockingApproval]);
    // Multi-Home collections bind this hook to null and provide the source's existing credential
    // lifetime. The same invocation engine owns admission, approval custody and retirement.
    const executeBound = React.useCallback(async <TResult>(
        capturedBinding: MountedAccountLifetime, deliver: (result: () => ActionExecuteResult, current: boolean) => TResult,
        actionId: ActionId, input: unknown, operation?: MountedOperation, callerContext?: ActionExecutorContext,
    ): Promise<TResult> => {
        // Once admitted, every Settings mutation belongs to the executor's captured
        // Account/credential lifetime, not the author's view or projection binding.
        const accountWrite = actionId === 'settings.set' || actionId === 'settings.reset';
        const retainInvocation = accountWrite || Boolean(operation?.executorOptions) || (operation?.retainInvocation ?? options?.retainInvocation);
        // A durable draft keeps its effect acknowledgement after navigation. Live-only
        // delivery ports and approval presentation still belong to the invoking view.
        const retainEffect = accountWrite || (operation?.retainEffectResult === true && !retainInvocation
            && isActionEffectResult(getActionSpec(actionId).sideEffectClass));
        const executionLifetime = retainEffect ? readServerAccountScopeOwnerLifetime(capturedBinding) : capturedBinding;
        // Dispatch and its pending recipient retain the same operands, not a later caller draft.
        let capturedInput = input;
        try { capturedInput = projectNativeJsonValueForTransport(input); } catch { /* The Action input owner reports invalid JSON. */ }
        const capturedScope = capturedBinding.scope;
        const caller = callerContext;
        const requestId = callerContext?.actionRequestId ?? operation?.actionRequestId ?? randomUUID();
        // Retained approval custody requires a concrete signal even without a caller signal.
        const retirement = new AbortController();
        const abort = () => retirement.abort();
        const view = retainEffect ? undefined : lifetime.onRetire(abort);
        const followsInvocation = !retainEffect && Boolean(capturedBinding.onInvocationRetire);
        const subscription = accountWrite ? undefined : followsInvocation
            ? capturedBinding.onInvocationRetire?.(abort)
            : executionLifetime.onRetire(abort);
        const cancellation = mergeAbortSignals([retirement.signal, operation?.signal ?? callerContext?.signal]);
        const invocationCurrent = () => (accountWrite || followsInvocation || capturedBinding.isCurrent())
            && !cancellation.signal.aborted;
        const isPresentable = () => lifetime.isActive() && invocationCurrent()
            && (!retainEffect || capturedBinding.isCurrent());
        const deliverToCaller = (result: ActionExecuteResult) => deliver(() => result, isPresentable());
        const frontDoorOptions = {
            ...options?.executorOptions,
            ...operation?.executorOptions,
            homeRuntimeRunner: operation?.executorOptions?.homeRuntimeRunner ?? options?.runner ?? options?.executorOptions?.homeRuntimeRunner,
            onBlockingApprovalPending: (pending: Readonly<{
                artifactId: string; scope: ServerAccountScope; signal?: AbortSignal;
            }>) => {
                if (!invocationCurrent()) return;
                operation?.onApprovalPending?.();
                presentBlockingApproval({ ...pending, signal: pending.signal ?? cancellation.signal });
            },
        };
        try {
        if (!capturedBinding.isCurrent() || cancellation.signal.aborted) return deliver(() => retired(requestId), false);
        // The admitted input includes the draft's original CAS. Never recapture it after approval.
        // Await the initial operation directly: later retirement cannot retract a durable ACK.
        // Per-invocation delivery ports cannot be reconstructed from a serialized approval input.
        // Live-only operands/ports need their invoking view. A serializable write's
        // durable approval does not become live-only merely because it has an effect.
        const invoke = !retainInvocation && capturedBinding === binding && areServerAccountScopesEqual(capturedScope, scope)
            ? frontDoor : createFrontDoorActionExecute(undefined, { ...frontDoorOptions,
                // The native review belongs to this mounted author. The admitted effect keeps its Account signal.
                ...(accountWrite && admittedLifetime && !operation?.confirmed
                    ? { nativeConfirmationSignal: getSignal() } : {}),
                ...(retainInvocation && (caller === undefined || caller.surface === 'ui') ? {
                    hostActionApprovalLifetime: { actionId, signal: cancellation.signal, surface: 'ui' },
                } : {}),
            });
        const result = await (operation?.confirmed ? invoke.confirmed : invoke)(actionId, capturedInput, {
            ...(caller ?? { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } }),
            serverId: capturedScope.serverId, expectedAccountId: capturedScope.accountId,
            signal: cancellation.signal,
            ...(operation?.defaultSessionId ? { defaultSessionId: operation.defaultSessionId } : {}),
            ...(requestId ? { actionRequestId: requestId } : {}),
            ...(operation?.onTransportIssued ? { onTransportIssued: operation.onTransportIssued } : {}),
            ...(operation?.sessionMessageDisplayText !== undefined ? { sessionMessageDisplayText: operation.sessionMessageDisplayText } : {}),
            ...(operation?.reviewApplyRetrySelection !== undefined ? { reviewApplyRetrySelection: operation.reviewApplyRetrySelection } : {}),
            ...(operation?.isPluginSettingsIntentCurrent ? { isPluginSettingsIntentCurrent: operation.isPluginSettingsIntentCurrent } : {}),
            ...(operation?.presentUserConfirmation ? { presentUserConfirmation: operation.presentUserConfirmation } : {}),
            ...(operation?.executionRunTargetMachineId ? { executionRunTargetMachineId: operation.executionRunTargetMachineId } : {}),
            ...(operation?.executionRunLaunchOrigin ? { executionRunLaunchOrigin: operation.executionRunLaunchOrigin } : {}),
            ...(operation?.executionRunSentRequest ? { executionRunSentRequest: operation.executionRunSentRequest } : {}),
            ...(operation?.externalActionTarget ? { externalActionTarget: operation.externalActionTarget } : {}),
            ...(operation?.registryListRead ? { registryListRead: operation.registryListRead } : {}),
            ...(operation?.newSessionDraftDeletion ? { newSessionDraftDeletion: operation.newSessionDraftDeletion } : {}),
            ...(operation?.deliverArtifactRevisionHead ? { deliverArtifactRevisionHead: operation.deliverArtifactRevisionHead } : {}),
            ...(operation?.openRoute ? { openRoute: operation.openRoute } : {}),
            ...(operation?.reviewPublicProfilePreparedAction ? { reviewPublicProfilePreparedAction: operation.reviewPublicProfilePreparedAction } : {}),
            ...(operation?.capturePublicProfilePreview ? { capturePublicProfilePreview: operation.capturePublicProfilePreview } : {}),
            ...(operation?.publicProfilePreviewAdmission ? { publicProfilePreviewAdmission: operation.publicProfilePreviewAdmission } : {}),
            ...(operation?.reviewNativeSignInLaunch ? { reviewNativeSignInLaunch: operation.reviewNativeSignInLaunch } : {}),
        });
        if (!result.ok) return deliverToCaller(result);
        const pending = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
        if (!pending.success) return deliverToCaller(result);
        if (!invocationCurrent()) return deliver(() => retired(requestId), false);
        const settled = await resumeActionExecutionResult({ result, actionId, actionInput: capturedInput, scope: capturedScope,
            signal: cancellation.signal, ...(requestId ? { requestId } : {}),
            onApprovalPending: registration => {
                operation?.onApprovalPending?.();
                approval.requestApproval(registration);
                options?.onApprovalPending?.(registration);
            },
        });
        return deliverToCaller(settled);
        } catch (error) {
            if (!invocationCurrent()) return deliver(() => retired(requestId), false);
            return deliver(() => { throw error; }, isPresentable());
        } finally {
            view?.dispose();
            subscription?.dispose();
            cancellation.dispose();
        }
    }, [admittedLifetime, approval.requestApproval, binding, frontDoor, getSignal, lifetime, options?.executorOptions, options?.onApprovalPending,
        options?.retainInvocation, options?.runner, presentBlockingApproval, scope]);
    const executeCaptured = React.useCallback((capturedBinding: MountedAccountLifetime, actionId: ActionId,
        input: unknown, operation?: MountedOperation, callerContext?: ActionExecutorContext): Promise<ActionExecuteResult> =>
        executeBound(capturedBinding, keepResult, actionId, input, operation, callerContext), [executeBound]);
    /** Dispatch a confirmed selection in one captured Home. A retry supplies only the failed editions. */
    const acceptSelectedTaskReturns = React.useCallback(async (
        capturedBinding: MountedAccountLifetime, selection: readonly SelectedTaskReturn[],
    ): Promise<readonly SelectedTaskReturnAcceptance[]> => {
        const items = selection.map(({ taskId, ownerAccountId, expectedVersion, returnVersion }) =>
            ({ taskId, ownerAccountId, expectedVersion, returnVersion }));
        if (items.length === 0) return [];
        const scope = { ...capturedBinding.scope };
        const { createTaskAcceptanceSelectionV1 } = await import('@happier-dev/protocol/todos/todoActionOperationsV1');
        const readTaskAcceptanceBasis = createTaskAcceptanceSelectionV1(scope, items);
        const results: SelectedTaskReturnAcceptance[] = [];
        // Personal Tasks can share an index row. Finish each ordinary write before starting the next.
        for (const item of items) {
            const { returnVersion, ...task } = item;
            const actionRequestId = randomUUID();
            const result = await executeCaptured(capturedBinding, INTERNAL_TASK_TRANSITION_ACTION_ID_V1, {
                ...task, claim: { kind: 'accept', returnVersion },
            }, { confirmed: true, actionRequestId, executorOptions: { readTaskAcceptanceBasis } })
                .catch((error: unknown): ActionExecuteResult => ({
                    ok: false, requestId: actionRequestId, ...normalizeActionExecutorThrownError(error, INTERNAL_TASK_TRANSITION_ACTION_ID_V1),
                }));
            results.push({ item, result });
        }
        return results;
    }, [executeCaptured]);
    const execute = React.useCallback(async (actionId: ActionId, input: unknown, operation?: MountedOperation): Promise<ActionExecuteResult> => {
        if (!binding || !scope || !isCurrent()) return retired(operation?.actionRequestId);
        return executeCaptured(binding, actionId, input, operation);
    }, [binding, executeCaptured, isCurrent, scope]);
    /** Present terminal results only to the live author of this admitted invocation. */
    const executeForPresentation = React.useCallback(async (...args: Parameters<typeof execute>): Promise<ActionExecuteResult | null> => {
        if (!binding || !scope || !isCurrent()) return null;
        return executeBound(binding, presentResult, ...args);
    }, [binding, executeBound, isCurrent, scope]);
    /** The mounted command dispatcher binds an ordinary child to this same engine and its private ports. */
    const executeForCaller = React.useCallback(async (actionId: ActionId, input: unknown, caller: ActionExecutorContext,
        operation?: MountedOperation): Promise<ActionExecuteResult> => {
        if (!binding || !scope || !isCurrent()) return retired(caller.actionRequestId ?? operation?.actionRequestId);
        return executeCaptured(binding, actionId, input, operation, caller);
    }, [binding, executeCaptured, isCurrent, scope]);
    /** Value-parsing clients unwrap only the terminal receipt delivered by this same mounted owner. */
    const executeValue = React.useCallback(async (actionId: ActionId, input: unknown, operation?: MountedOperation): Promise<unknown> => {
        const result = await execute(actionId, input, operation);
        requireActionSuccess(result);
        return result.result;
    }, [execute]);
    return { execute, executeForCaller, executeCaptured, acceptSelectedTaskReturns, executeValue, executeForPresentation, ready: isCurrent(), isCurrent, cancel, getSignal, approval, binding: credentialBinding, resolution };
}
