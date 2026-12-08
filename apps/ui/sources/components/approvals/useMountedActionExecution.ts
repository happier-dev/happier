import * as React from 'react';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';

import { resumeActionExecutionResult, type ActionApprovalContinuation } from './actionApprovalContinuation';
import { useActionApprovalContinuation } from './useActionApprovalContinuation';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isActionEffectResult } from '@/sync/domains/scope/actionAccountScopeError';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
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

function createMountedLifetime(binding: ServerCredentialAccountScopeBinding | null | undefined) {
    let active = true;
    let controller: AbortController | undefined;
    let retirement: { dispose: () => void } | undefined;
    const cancel = () => {
        active = false;
        retirement?.dispose();
        retirement = undefined;
        controller?.abort();
    };
    return {
        binding,
        isActive: () => active,
        cancel,
        /**
         * An idle lifetime takes interest again and keeps its identity. One that issued a signal
         * stays withdrawn with the work admitted under it, and reports `false`.
         */
        resume: () => {
            if (controller) return false;
            active = true;
            return true;
        },
        getSignal: () => {
            if (!active || (binding && !binding.isCurrent())) return createAbortedSignal();
            if (!controller) {
                controller = new AbortController();
                retirement = binding?.onRetire(cancel);
                if (!active) {
                    retirement?.dispose();
                    retirement = undefined;
                }
            }
            return controller.signal;
        },
    };
}

/** Reconnect a mounted author's original public Action to its typed approval result. */
export function useMountedActionExecution(scopeOrHome: ServerAccountScope | string | null | undefined,
    options?: Readonly<{ onApprovalPending?: (registration: ActionApprovalContinuation) => void; runner?: SystemTaskRunner;
        /** Retain this mounted invocation's private operands/target across approval. */
        retainInvocation?: true;
        /** Existing local delivery ports; admission and approval presentation stay with this owner. */
        executorOptions?: MountedExecutorOptions;
    }>) {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(typeof scopeOrHome === 'string' ? scopeOrHome : scopeOrHome?.serverId ?? null);
    const scope = typeof scopeOrHome === 'string' ? binding?.scope : scopeOrHome;
    const [storedLifetime, setLifetime] = React.useState(() => createMountedLifetime(binding));
    const lifetime = storedLifetime.binding === binding ? storedLifetime : createMountedLifetime(binding);
    if (storedLifetime !== lifetime) setLifetime(lifetime);
    // Whether the latest render drew this lifetime as withdrawn (a hidden retained surface rendered after cleanup).
    const drewWithdrawnRef = React.useRef(false);
    drewWithdrawnRef.current = !lifetime.isActive();
    const [, redraw] = React.useReducer((count: number) => count + 1, 0);
    React.useEffect(() => {
        // Effect replay restores interest only while the binding is current. An idle control resumes
        // the lifetime it has, so a revealed surface that drew nothing from the withdrawal renders nothing.
        if (!lifetime.isActive()) {
            if (binding && !binding.isCurrent()) return;
            if (!lifetime.resume()) {
                setLifetime(createMountedLifetime(binding));
                return;
            }
            if (drewWithdrawnRef.current) redraw();
        }
        return lifetime.cancel;
    }, [binding, lifetime]);
    const isCurrent = React.useCallback(() => Boolean(binding?.isCurrent()
        && areServerAccountScopesEqual(binding.scope, scope) && lifetime.isActive()), [binding, lifetime, scope]);
    const { cancel, getSignal } = lifetime;
    const scopeKey = binding ? `${serverAccountScopeKeySuffix(binding.scope)}:${binding.revision}` : JSON.stringify(['unbound', scopeOrHome]);
    const approval = useActionApprovalContinuation({ scopeKey, serverId: scope?.serverId ?? '', onExecuted });
    const presentBlockingApproval = React.useCallback((capturedBinding: ServerCredentialAccountScopeBinding,
        current: () => boolean, fallbackSignal: AbortSignal,
        pending: Readonly<{ artifactId: string; signal?: AbortSignal }>) => {
        if (!current()) return;
        const registration: ActionApprovalContinuation = {
            artifactId: pending.artifactId, scope: capturedBinding.scope, refreshAfterExecution: false,
            signal: pending.signal ?? fallbackSignal, onExecuted: async () => 'ignored',
        };
        approval.requestApproval(registration);
        options?.onApprovalPending?.(registration);
    }, [approval.requestApproval, options?.onApprovalPending]);
    // Preserve the existing default port's lazy executor reuse for ordinary single-Home controls.
    const frontDoor = React.useMemo(() => createFrontDoorActionExecute(undefined, {
        ...options?.executorOptions,
        homeRuntimeRunner: options?.runner ?? options?.executorOptions?.homeRuntimeRunner,
        onBlockingApprovalPending: pending => {
            if (binding && isCurrent()) presentBlockingApproval(binding, isCurrent, pending.signal ?? getSignal(), pending);
        },
    }), [binding, getSignal, isCurrent, options?.executorOptions, options?.runner, presentBlockingApproval]);
    // Multi-Home collections bind this hook to null and provide the source's existing credential
    // lifetime. The same invocation engine owns admission, approval custody and retirement.
    const executeCaptured = React.useCallback(async (capturedBinding: ServerCredentialAccountScopeBinding,
        actionId: ActionId, input: unknown, operation?: MountedOperation, callerContext?: ActionExecutorContext): Promise<ActionExecuteResult> => {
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
        const subscription = accountWrite ? undefined : executionLifetime.onRetire(() => retirement.abort());
        const cancellation = mergeAbortSignals([retirement.signal, retainEffect ? undefined : getSignal(),
            operation?.signal ?? callerContext?.signal]);
        const invocationCurrent = () => (accountWrite || capturedBinding.isCurrent()) && !cancellation.signal.aborted;
        if (!capturedBinding.isCurrent() || cancellation.signal.aborted) { subscription?.dispose(); cancellation.dispose(); return retired(requestId); }
        const frontDoorOptions = {
            ...options?.executorOptions,
            ...operation?.executorOptions,
            homeRuntimeRunner: operation?.executorOptions?.homeRuntimeRunner ?? options?.runner ?? options?.executorOptions?.homeRuntimeRunner,
            onBlockingApprovalPending: ({ artifactId, signal }: Readonly<{
                artifactId: string; signal?: AbortSignal }>) => {
                if (!invocationCurrent()) return;
                operation?.onApprovalPending?.();
                presentBlockingApproval(capturedBinding, invocationCurrent, cancellation.signal, { artifactId, signal });
            },
        };
        try {
        // The admitted input includes the draft's original CAS. Never recapture it after approval.
        // Await the initial operation directly: later retirement cannot retract a durable ACK.
        // Per-invocation delivery ports cannot be reconstructed from a serialized approval input.
        // Live-only operands/ports need their invoking view. A serializable write's
        // durable approval does not become live-only merely because it has an effect.
        const invoke = !retainInvocation && capturedBinding === binding && areServerAccountScopesEqual(capturedScope, scope)
            ? frontDoor : createFrontDoorActionExecute(undefined, { ...frontDoorOptions,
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
            ...(operation?.isPluginSettingsIntentCurrent ? { isPluginSettingsIntentCurrent: operation.isPluginSettingsIntentCurrent } : {}),
            ...(operation?.presentUserConfirmation ? { presentUserConfirmation: operation.presentUserConfirmation } : {}),
            ...(operation?.executionRunTargetMachineId ? { executionRunTargetMachineId: operation.executionRunTargetMachineId } : {}),
            ...(operation?.executionRunLaunchOrigin ? { executionRunLaunchOrigin: operation.executionRunLaunchOrigin } : {}),
            ...(operation?.externalActionTarget ? { externalActionTarget: operation.externalActionTarget } : {}),
            ...(operation?.openRoute ? { openRoute: operation.openRoute } : {}),
            ...(operation?.reviewPublicProfilePreparedAction ? { reviewPublicProfilePreparedAction: operation.reviewPublicProfilePreparedAction } : {}),
            ...(operation?.capturePublicProfilePreview ? { capturePublicProfilePreview: operation.capturePublicProfilePreview } : {}),
            ...(operation?.publicProfilePreviewAdmission ? { publicProfilePreviewAdmission: operation.publicProfilePreviewAdmission } : {}),
            ...(operation?.reviewNativeSignInLaunch ? { reviewNativeSignInLaunch: operation.reviewNativeSignInLaunch } : {}),
        });
        if (!result.ok) return result;
        const pending = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
        if (!pending.success) return result;
        if (!invocationCurrent()) return retired(requestId);
        return await resumeActionExecutionResult({ result, actionId, actionInput: capturedInput, scope: capturedScope,
            signal: cancellation.signal, ...(requestId ? { requestId } : {}),
            onApprovalPending: registration => {
                operation?.onApprovalPending?.();
                approval.requestApproval(registration);
                options?.onApprovalPending?.(registration);
            },
        });
        } catch (error) {
            if (!invocationCurrent()) return retired(requestId);
            throw error;
        } finally { subscription?.dispose(); cancellation.dispose(); }
    }, [approval.requestApproval, binding, frontDoor, getSignal, options?.executorOptions, options?.onApprovalPending,
        options?.retainInvocation, options?.runner, presentBlockingApproval, scope]);
    const execute = React.useCallback(async (actionId: ActionId, input: unknown, operation?: MountedOperation): Promise<ActionExecuteResult> => {
        if (!binding || !scope || !isCurrent()) return retired(operation?.actionRequestId);
        return executeCaptured(binding, actionId, input, operation);
    }, [binding, executeCaptured, isCurrent, scope]);
    /** Present terminal results only to the live view. Retained effects can finish after it closes. */
    const executeForPresentation = React.useCallback(async (...args: Parameters<typeof execute>): Promise<ActionExecuteResult | null> => {
        try {
            const result = await execute(...args);
            return isCurrent() && (result.ok || result.errorCode !== 'cancelled') ? result : null;
        } catch (error) {
            if (isCurrent()) throw error;
            return null;
        }
    }, [execute, isCurrent]);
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
    return { execute, executeForCaller, executeCaptured, executeValue, executeForPresentation, ready: isCurrent(), isCurrent, cancel, getSignal, approval, binding, resolution };
}
