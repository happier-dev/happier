import * as React from 'react';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useConnectedServiceRecoveryCreditMachineTarget } from '@/hooks/server/connectedServices/useConnectedServiceRecoveryCreditMachineTarget';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { Modal } from '@/modal';
import {
    getConnectedServiceQuotaRecoveryCreditCheckInput,
    hasNewRecoveryCreditObservation,
    readConnectedServiceQuotaRecoveryCreditActionPresentation,
    resolveConnectedServiceQuotaRecoveryCreditReceiptNoticeKey,
    type UnconfirmedAccountUsageReset,
} from '@/sync/domains/connectedServices/connectedServiceQuotaRecoveryCreditReceiptPresentation';
import { readMachineAdministrationTargetObservation, readMachineAdministrationTargetPreferenceFromDevice } from '@/sync/domains/state/machineAdministrationUiState';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1, readSelectedMachineAdministrationTarget } from '@/sync/domains/machines/administration/selectionPreferences';
import { doesMachineAdministrationTargetMatchActiveAccount, resolveFreshMachineAdministrationExecutionTarget } from '@/sync/domains/machines/administration/useTargetSelection';
import { resolveMachineControlTargetForSessionFromState } from '@/sync/ops/sessionMachineTarget';
import { storage } from '@/sync/domains/state/storageStore';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export type AccountUsageResetAction = Readonly<{
    pending: boolean;
    /** Ends the caller's wait. An issued provider request can still complete. */
    cancelWait?: () => void;
    outcome: UnconfirmedAccountUsageReset | null;
    /** Applies one usage reset and returns the shared Action's settlement. */
    use: (providerCreditId: string | null) => Promise<ActionExecuteResult | undefined>;
    /** Requests a quota refresh. A later usage publication replaces the temporary status. */
    check: () => Promise<void>;
}>;

/** Spend a published reset on the account's Session Machine, the selected Connected Accounts Machine or the opened Session's Machine. */
export function useAccountUsageResetAction(params: Readonly<{
    serviceId: string;
    accountId: string;
    serverId?: string;
    /** The Session whose page shows the reset; its Machine is known even before the Home's list has loaded. */
    openedSessionId?: string;
    /** Detail admission: null refuses; a machine id must still be the fresh Account choice. */
    machineId?: string | null;
    snapshotFetchedAtMs: number | null;
    onApplied: () => void;
    recoveryCreditsObservedAtMs?: number | null;
    /** Keep the invoked row visible if its credit inventory changes before the result. */
    onRetainRow?: (retain: boolean) => void;
}>): AccountUsageResetAction {
    const activeServerId = useActiveServerSnapshot().serverId;
    const { serverId, openedSessionId } = params;
    const { binding, execute, isCurrent } = useMountedActionExecution(serverId ?? activeServerId);
    const openedScope = serverId === undefined ? undefined : binding?.scope ?? null;
    const sessionTarget = useConnectedServiceRecoveryCreditMachineTarget({
        serviceId: params.serviceId,
        profileId: params.accountId,
        enabled: params.machineId === undefined,
        accountScope: openedScope,
    });
    const [activity, setActivity] = React.useState<AbortController | 'checking' | null>(null);
    const pending = activity !== null;
    const cancelWait = React.useCallback(() => {
        if (activity && activity !== 'checking') activity.abort();
    }, [activity]);
    const [presented, setPresented] = React.useState<Readonly<{
        binding: typeof binding;
        serviceId: string;
        accountId: string;
        machineId: string;
        previousObservationAtMs: number | null;
        outcome: UnconfirmedAccountUsageReset;
    }> | null>(null);
    const { serviceId, accountId, snapshotFetchedAtMs, recoveryCreditsObservedAtMs, onApplied, onRetainRow, machineId: admittedMachineId } = params;
    const newestObservationAtMs = React.useRef(snapshotFetchedAtMs);
    React.useLayoutEffect(() => { newestObservationAtMs.current = snapshotFetchedAtMs; }, [snapshotFetchedAtMs]);
    const current = presented?.binding === binding && presented?.serviceId === serviceId
        && presented.accountId === accountId ? presented : null;
    const quotaUpdated = current !== null && hasNewRecoveryCreditObservation(recoveryCreditsObservedAtMs, current.previousObservationAtMs);
    const outcome = quotaUpdated ? null : current?.outcome ?? null;
    React.useEffect(() => {
        if (!quotaUpdated) return;
        setPresented(null);
        onRetainRow?.(false);
    }, [onRetainRow, quotaUpdated]);
    const use = React.useCallback(async (providerCreditId: string | null) => {
        if (pending || outcome?.kind === 'unknown') return;
        const selectionScope = openedScope === undefined ? storage.getState().settingsScope : openedScope;
        const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts;
        const selected = readSelectedMachineAdministrationTarget(
            readMachineAdministrationTargetPreferenceFromDevice(selectionScope, selectionKey),
            readMachineAdministrationTargetObservation(selectionScope, selectionKey),
        );
        const selectedMachine = doesMachineAdministrationTargetMatchActiveAccount({
            target: selected, activeAccountServerId: openedScope === undefined ? activeServerId : openedScope?.serverId,
        }) ? resolveFreshMachineAdministrationExecutionTarget(selected,
            openedScope === undefined ? undefined : { accountScope: openedScope })?.machine.id ?? null : null;
        let target = sessionTarget;
        if (!target && selectedMachine === null && openedSessionId !== undefined && binding) {
            const opened = resolveMachineControlTargetForSessionFromState(storage.getState(),
                { serverId: binding.scope.serverId, sessionId: openedSessionId });
            if (opened) target = { machineId: opened.machineId, sessionId: openedSessionId };
        }
        // The distinct session usage surface retains its bound-session target;
        // Account detail must not substitute that target for its explicit choice.
        const machineId = admittedMachineId === undefined
            ? target?.machineId ?? selectedMachine
            : admittedMachineId !== null && admittedMachineId === selectedMachine ? admittedMachineId : null;
        if (!machineId) {
            await Modal.alert(t('common.error'), t('connectedServices.quota.recoveryCreditMachineUnavailable'));
            return;
        }
        const waiter = new AbortController();
        setActivity(waiter);
        onRetainRow?.(true);
        setPresented(null);
        let nextOutcome: UnconfirmedAccountUsageReset | null = null;
        try {
            const execution = await execute('connectedServices.quota.reset', {
                machineId,
                ...(admittedMachineId === undefined && target ? { sessionId: target.sessionId } : {}),
                serviceId,
                profileId: accountId,
                sourceSnapshotFetchedAtMs: snapshotFetchedAtMs,
                ...(providerCreditId ? { providerCreditId } : {}),
            }, { signal: waiter.signal });
            if (!isCurrent()) return execution;
            const { outcome, failure, result } = readConnectedServiceQuotaRecoveryCreditActionPresentation(execution);
            nextOutcome = outcome?.kind === 'unknown' ? outcome : null;
            if (outcome?.kind === 'used') {
                onApplied();
            } else if (outcome?.kind === 'unknown') {
                return execution;
            } else if (failure) {
                if (failure.errorCode !== 'cancelled' && !isActionApprovalDeclinedErrorCode(failure.errorCode)) {
                    // The Machine can heartbeat while its daemon serves no RPC, so the reset was never attempted.
                    await Modal.alert(t('common.error'), failure.errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
                        ? t('connectedServices.quota.recoveryCreditMachineUnavailable')
                        : resolveActionExecutionErrorMessage(failure, t('errors.operationFailed')));
                }
            } else if (result?.ok) {
                const noticeKey = resolveConnectedServiceQuotaRecoveryCreditReceiptNoticeKey(result.receipt.status);
                if (noticeKey) await Modal.alert(t('common.info'), t(noticeKey));
                onApplied();
            } else {
                await Modal.alert(t('common.error'), t('errors.operationFailed'));
            }
            return execution;
        } finally {
            setActivity(null);
            if (nextOutcome && isCurrent()) setPresented({
                binding, serviceId, accountId, machineId,
                previousObservationAtMs: newestObservationAtMs.current,
                outcome: nextOutcome,
            });
            else onRetainRow?.(false);
        }
    }, [accountId, activeServerId, admittedMachineId, binding, execute, isCurrent, serviceId, onApplied, onRetainRow, openedScope, openedSessionId, outcome, pending, sessionTarget, snapshotFetchedAtMs]);
    const check = React.useCallback(async () => {
        if (pending || !outcome || !current || !isCurrent()) return;
        const input = getConnectedServiceQuotaRecoveryCreditCheckInput(serviceId, accountId, current.machineId);
        if (!input) return;
        setActivity('checking');
        try {
            const result = await execute('connectedServices.quota.refresh', input);
            if (!result.ok && isCurrent()) {
                await Modal.alert(t('common.error'), presentActionExecutionFailure(result).reason);
            }
        } finally {
            setActivity(null);
        }
    }, [accountId, current, execute, isCurrent, serviceId, outcome, pending]);
    return { pending, outcome, use, check, ...(activity && activity !== 'checking' ? { cancelWait } : {}) };
}
