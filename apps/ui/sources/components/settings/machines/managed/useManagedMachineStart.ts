import * as React from 'react';
import { projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedIntentResult } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveManagedMachinePendingPowerIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';

import { awaitActionApprovalResult } from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

import { managedReceiptPowerIntents, readManagedStartAnswerDueAt } from './managedCreationPresentation';
import { createManagedProvisionerClient, projectManagedProvisionerFailure, type ManagedProvisionerFailure } from './managedProvisionerClient';
import { useManagedProvisionerPresentation } from './useManagedProvisionerPresentation';

export type ManagedMachinePowerFailure = ManagedProvisionerFailure | Extract<ManagedIntentResult, { kind: 'refused' }>;

function readPowerFailure(result: ManagedIntentResult): ManagedMachinePowerFailure | null {
    if (result.kind === 'accepted') return null;
    if (result.kind === 'refused') return result;
    return projectManagedProvisionerFailure('intent_changed');
}

type ManagedMachinePowerIntent = ReturnType<typeof managedReceiptPowerIntents>[number];

export type ManagedMachinePower = Readonly<{
    submit(): void;
    pending: boolean;
    failure: ManagedMachinePowerFailure | null;
    reviewApproval: (() => void) | null;
}>;

export type ManagedMachineStart = Omit<ManagedMachinePower, 'submit'> & Readonly<{ start(): void }>;

/**
 * One power change of a created machine, outside its own page: a waiting page's Start and a Machines row's Stop or Start
 * share this admission, its approval and its refusal. The caller names the row this person may control, the change that
 * fits its state, and the scope one attempt belongs to; without a target or change nothing can be sent.
 */
export function useManagedMachinePower(input: Readonly<{
    serverId: string;
    target: ManagedMachineReadSnapshotV1 | null;
    intent: ManagedMachinePowerIntent | null;
    binding: ServerCredentialAccountScopeBinding | undefined;
    scopeKey: string;
    /** For a caller with no place of its own to say it. */
    onFailure?(failure: ManagedMachinePowerFailure): void;
}>): ManagedMachinePower {
    const { serverId, target, intent, binding, scopeKey } = input;
    const { approvalPending, openApproval, requestApproval } = useActionApprovalContinuation({ serverId, scopeKey, onExecuted() {} });
    const onFailure = useEventCallback((failure: ManagedMachinePowerFailure) => input.onFailure?.(failure));
    const inFlight = React.useRef<AbortController | null>(null);
    const [attempt, setAttempt] = React.useState<Readonly<{ scopeKey: string; request: AbortController; wakeRevision?: number } & (
        { kind: 'pending' } | { kind: 'settled'; failure: ManagedMachinePowerFailure | null }
    )> | null>(null);
    const currentTarget = React.useRef<Readonly<{ scopeKey: string; target: typeof target; intent: typeof intent }> | null>(null);
    React.useLayoutEffect(() => {
        currentTarget.current = { scopeKey, target, intent };
        return () => { currentTarget.current = null; };
    }, [scopeKey, target, intent]);
    React.useEffect(() => () => {
        inFlight.current?.abort();
        inFlight.current = null;
    }, [binding, scopeKey]);

    const currentAttempt = attempt?.scopeKey === scopeKey && !attempt.request.signal.aborted ? attempt : null;
    // The accepted wake can settle before the inventory arrives with the new intent revision.
    const awaitingWakeObservation = currentAttempt?.kind === 'settled' && !currentAttempt.failure
        && currentAttempt.wakeRevision !== undefined && currentAttempt.wakeRevision === target?.intentRevision && intent !== null;
    const submit = React.useCallback(() => {
        const current = currentTarget.current;
        if (!target || !binding || !intent || inFlight.current || awaitingWakeObservation || !binding.isCurrent() || current?.scopeKey !== scopeKey
            || current.target !== target || current.intent !== intent) return;
        const request = new AbortController();
        inFlight.current = request;
        const retirement = binding.onRetire(() => request.abort());
        setAttempt({ scopeKey, request, kind: 'pending',
            ...(intent === 'start' || intent === 'resume' ? { wakeRevision: target.intentRevision } : {}) });
        const client = createManagedProvisionerClient(binding.scope, target.homeId);
        const settle = (failure: ManagedMachinePowerFailure | null) => {
            retirement.dispose();
            if (inFlight.current === request) inFlight.current = null;
            if (currentTarget.current) {
                setAttempt(value => value?.request === request ? { ...value, kind: 'settled', failure } : value);
                if (failure) onFailure(failure);
            }
        };
        void awaitActionApprovalResult<ManagedIntentResult, ManagedMachinePowerFailure | null>({
            signal: request.signal,
            succeeded: readPowerFailure,
            failed: (code, failure) => projectManagedProvisionerFailure(code, failure?.details, failure?.requestId, failure?.failureCause),
            aborted: () => null,
            execute: async callbacks => {
                const result = await client.execute('machines.managed.power.set', {
                    homeId: target.homeId, managedId: target.id, intent, when: 'now',
                    expectedRevision: target.intentRevision,
                }, { ...callbacks, onApprovalPending: requestApproval });
                if (result.kind === 'approval_pending') return { approvalPending: true };
                if (result.kind === 'succeeded') return readPowerFailure(result.value);
                return result.kind === 'failed' ? result : projectManagedProvisionerFailure('invalid_action_output');
            },
        }).then(settle, error => settle(projectManagedProvisionerFailure(
            readActionErrorCodeV1(error) ?? 'action_failed', undefined, undefined, projectActionFailureCauseV1(error),
        )));
    }, [target, binding, intent, awaitingWakeObservation, scopeKey, onFailure, requestApproval]);
    return {
        pending: currentAttempt?.kind === 'pending' || awaitingWakeObservation,
        failure: currentAttempt?.kind === 'settled' ? currentAttempt.failure : null,
        reviewApproval: approvalPending ? openApproval : null,
        submit,
    };
}

/** Reads a start that is underway again once its computer should have answered, on the clock every presence word shares. */
export function useManagedStartNowMs(machine: ManagedMachineReadSnapshotV1 | null | undefined): number {
    return useSessionListRuntimeDeadlineNowMs(React.useCallback((nowMs: number) => {
        const dueAt = machine ? readManagedStartAnswerDueAt(machine) : null;
        return dueAt !== null && Number.isFinite(dueAt) && dueAt > nowMs ? dueAt : null;
    }, [machine]));
}

/**
 * Starts one created machine from a page that waits for it: the same power admission and wake verb as Machines.
 * The caller names the row this person may control and the scope one attempt belongs to; null offers no Start.
 */
export function useManagedMachineStart(input: Readonly<{
    serverId: string;
    target: ManagedMachineReadSnapshotV1 | null;
    binding: ServerCredentialAccountScopeBinding | undefined;
    scopeKey: string;
}>): ManagedMachineStart | null {
    const { serverId, binding, scopeKey } = input;
    const target = input.target?.creationState === 'active' ? input.target : null;
    const presentation = useManagedProvisionerPresentation({
        serverId, accountScope: target ? binding?.scope : null, purpose: 'mark',
        controller: target?.controller, provider: target?.launch?.provider, schemaVersion: target?.launch?.schemaVersion,
    });
    const supported = target?.reviewedFacts?.retentionCapabilities.supportedIntents
        ?? presentation.descriptor?.retention.supportedIntents ?? [];
    const intent = target && managedReceiptPowerIntents(target, supported).find(value => value === 'start' || value === 'resume') || null;
    // A wake Home already submitted reads as Starting in every pane until native power reports running, whoever pressed
    // Start: the request settling is not the workspace starting.
    const submittedWake = target ? resolveManagedMachinePendingPowerIntentV1(target) : null;
    const wakeSubmitted = submittedWake === 'start' || submittedWake === 'resume';
    const { submit, pending, failure, reviewApproval } = useManagedMachinePower({ serverId, target, intent, binding, scopeKey });
    const available = !!(target && binding && (intent || wakeSubmitted));
    const starting = wakeSubmitted || pending;
    return React.useMemo(() => available ? { pending: starting, failure, reviewApproval, start: submit } : null,
        [available, starting, failure, reviewApproval, submit]);
}
