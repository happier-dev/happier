import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { computeSshHostKeyFingerprint } from '@happier-dev/protocol/ssh/hostTrust';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { MachineRepairEffectResultV1Schema, MachineRepairStateV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

import { Modal } from '@/modal';
import { t } from '@/text';
import { restartBrokerMachine } from '@/sync/api/machines/brokerMachineRepairSetup';
import { useScopedActionRun } from '@/components/machines/security/useScopedActionRun';
import { homeDomainFailureCode, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import { isActionOperationTerminal } from '@/sync/domains/actionOperations/actionOperationStore';
import { useMachineSetupActionOperation } from '@/sync/domains/actionOperations/useActionOperations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

export type MachineRepairState = ReturnType<typeof MachineRepairStateV1Schema.parse>;
export type MachineRepairEffect = ReturnType<typeof MachineRepairEffectResultV1Schema.parse>;
export type MachineRepairCommand = 'restart' | 'reboot';

export type MachineRepairRead =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'state'; state: MachineRepairState }>
    /** The Home answered that it can't, or that this person may not. */
    | Readonly<{ kind: 'refused'; code: string }>;

/** What the last press did; null while nothing was pressed since the row opened. */
export type MachineRepairPress = Readonly<{ command: MachineRepairCommand }> & (
    | Readonly<{ kind: 'running'; approvalPending: boolean }>
    | Readonly<{ kind: 'settled'; effect: MachineRepairEffect }>
    | Readonly<{ kind: 'refused'; code: string }>
);

const PRESENT_USER = { surface: 'ui', authority: 'present_user' } as const;

/** One repair Action for one Home, with the refusal the Home gave. */
export async function executeMachineRepairAction(scope: ServerAccountScope, actionId: ActionId, machineId: string,
    options?: Readonly<{ confirmed?: true; signal?: AbortSignal }>): Promise<ActionExecuteResult> {
    const execute = scopedHomeActionExecutor(scope);
    return await (options?.confirmed ? execute.confirmed : execute)(actionId, { machineId },
        { ...PRESENT_USER, ...(options?.signal ? { signal: options.signal } : {}) });
}

export function readMachineRepairFailureCode(failure: Extract<ActionExecuteResult, { ok: false }>): string {
    return homeDomainFailureCode(homeDomainFailureFromActionFailure(failure));
}

/**
 * Repair over SSH for one Machine the Home looks after: where it stands, as the Home says it, and the two things it can
 * do. The Home owns the state; this reads it again when the Home says the Machine changed, when it comes or goes, when
 * its Setup ends, and after an own press.
 */
export function useMachineRepair(input: Readonly<{ serverId: string; machineId: string; online: boolean; enabled: boolean }>) {
    const { serverId, machineId, online, enabled } = input;
    const { lifetime, run, inFlight } = useScopedActionRun(serverId);
    const [read, setRead] = React.useState<MachineRepairRead>({ kind: 'loading' });
    const [press, setPress] = React.useState<MachineRepairPress | null>(null);
    const latestRead = React.useRef<Promise<void> | null>(null);
    const lastRepairDueAt = React.useRef<number | undefined>(undefined);

    const reload = React.useCallback(() => {
        if (!enabled || !lifetime?.isCurrent()) return;
        const pending: Promise<void> = executeMachineRepairAction(lifetime.scope, MACHINE_REPAIR_ACTION_IDS_V1.get, machineId)
            .catch(() => null)
            .then(result => {
                if (!lifetime.isCurrent()) return;
                // A press that awaited a superseded read must settle after the latest read applies its receipt.
                if (latestRead.current !== pending) return latestRead.current ?? undefined;
                const state = result?.ok ? MachineRepairStateV1Schema.safeParse(result.result) : null;
                if (state?.success) {
                    const { dueAt } = state.data;
                    // A new Home receipt supersedes the last press. Its return can still settle that same press.
                    if (dueAt !== undefined && dueAt !== lastRepairDueAt.current) {
                        setPress(current => current?.kind === 'running' ? current : null);
                    }
                    lastRepairDueAt.current = dueAt;
                    return setRead({ kind: 'state', state: state.data });
                }
                const code = result && !result.ok ? readMachineRepairFailureCode(result) : 'invalid_action_output';
                // A read that didn't get through keeps what the Home said last; pressing asks the Home again anyway.
                setRead(current => current.kind === 'state' && !isRepairRefusal(code) ? current : { kind: 'refused', code });
            });
        latestRead.current = pending;
        return pending;
    }, [enabled, lifetime, machineId]);

    const setup = useMachineSetupActionOperation(enabled && lifetime
        ? { serverId, machineId, accountId: lifetime.scope.accountId } : null);
    const setupRunning = setup !== null && !isActionOperationTerminal(setup.snapshot.state);
    React.useEffect(() => { void reload(); }, [reload, online, setupRunning]);
    React.useEffect(() => {
        if (!enabled || !lifetime) return;
        return subscribeHomeAccountChange(event => {
            if (event.changeKinds && !event.changeKinds.includes('machine')) return;
            if (event.entityIds && !event.entityIds.includes(machineId)) return;
            void reload();
        }, { serverIds: [lifetime.scope.serverId], includeCatchUpPending: 'recovery' });
    }, [enabled, lifetime, machineId, reload]);

    const start = React.useCallback(async (command: MachineRepairCommand) => {
        if (inFlight()) return;
        const actionId = MACHINE_REPAIR_ACTION_IDS_V1[command];
        const broker = read.kind === 'state' ? read.state.broker : undefined;
        const target = broker?.target;
        const fingerprint = target ? computeSshHostKeyFingerprint(target.hostKey.split(' ')[1]!) : null;
        if (broker && (!target || !fingerprint || command !== 'restart' ||
            !await Modal.confirm(t('alwaysOnLookAfter.repair.restart'), t('alwaysOnLookAfter.repair.brokerConfirm', {
                address: target.address, port: String(target.port), fingerprint,
            }), { confirmText: t('alwaysOnLookAfter.repair.restart'), cancelText: t('common.cancel') }))) return;
        if (inFlight()) return;
        setPress({ command, kind: 'running', approvalPending: false });
        const result = await run(actionId, { machineId },
            // The reboot's own dialog was its confirmation.
            async (signal, bound) => {
                if (broker && target && fingerprint) {
                    const result = await restartBrokerMachine(bound.scope, { machineId, installationId: broker.installationId,
                        target: { ...target, fingerprint } }, signal);
                    return result ? { ok: true, result } : { ok: false, error: 'broker_unavailable', errorCode: 'broker_unavailable' };
                }
                return executeMachineRepairAction(bound.scope, actionId, machineId,
                    { signal, ...(command === 'reboot' ? { confirmed: true as const } : {}) });
            },
            () => setPress({ command, kind: 'running', approvalPending: true }));
        if (!result) return setPress(null);
        const effect = result.ok ? MachineRepairEffectResultV1Schema.safeParse(result.result) : null;
        // What the Home waits for now is read before the press says how it ended.
        await reload();
        if (effect?.success) return setPress({ command, kind: 'settled', effect: effect.data });
        const code = result.ok ? 'invalid_action_output' : readMachineRepairFailureCode(result);
        setPress(code === 'approval_canceled' || code === 'approval_declined' ? null : { command, kind: 'refused', code });
    }, [inFlight, machineId, read, reload, run]);

    return { read, press, start, reload, setupOperation: setupRunning ? setup : null };
}

/** An answer about repair itself, as opposed to a Home that couldn't be reached. */
function isRepairRefusal(code: string): boolean {
    return code === 'broker_ssh_custody_unverified' || code === 'broker_unavailable' || code === 'machine_access_denied' || code === 'machine_unavailable' || code === 'unsupported_action';
}
