import { formatHappierAsOfTime } from '@happier-dev/plugin-ui/presentation';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { getPreferredLanguage, t } from '@/text';

import type { MachineRepairPress, MachineRepairState } from './useMachineRepair';

export type MachineRepairNames = Readonly<{ home: string; machine: string }>;

/** What a refusal of the Home, of the setup on the server, or of the first connection says. */
export function machineRepairRefusalLine(code: string, { home, machine }: MachineRepairNames): string {
    switch (code) {
        case 'broker_unavailable': return t('alwaysOnLookAfter.repair.refusals.privateBroker', { home });
        case 'ssh_unavailable': return t('alwaysOnLookAfter.repair.refusals.noConnection', { home });
        case 'target_invalid': return t('alwaysOnLookAfter.repair.refusals.address', { home });
        case 'machine_unavailable': return t('alwaysOnLookAfter.repair.refusals.machine', { home, machine });
        case 'machine_access_denied': return t('alwaysOnLookAfter.repair.refusals.access', { machine });
        case 'repair_off':
        case 'repair_unavailable': return t('alwaysOnLookAfter.repair.refusals.notSetUp');
        case 'management_off': return t('alwaysOnLookAfter.repair.refusals.notLookedAfter', { home, machine });
        case 'foreign_home': return t('alwaysOnLookAfter.repair.refusals.otherHome', { machine });
        case 'setup_stale':
        case 'target_mismatch':
        case 'setup_proof_invalid': return t('alwaysOnLookAfter.repair.refusals.changed');
        case 'custody_unavailable': return t('alwaysOnLookAfter.repair.keyUnavailable', { home });
        case 'host_key_changed': return t('alwaysOnLookAfter.repair.identityChanged', { home });
        case 'authentication_failed': return t('machineMaintenance.repairAuthenticationFailed');
        case 'repair_in_progress': return t('alwaysOnLookAfter.repair.refusals.inProgress', { machine });
        case 'unsupported_repair_service': return t('alwaysOnLookAfter.repair.refusals.service', { machine });
        case 'unsupported_sshd_configuration': return t('alwaysOnLookAfter.repair.refusals.sshSettings', { machine });
        case 'sudo_unavailable': return t('alwaysOnLookAfter.repair.refusals.administrator', { machine });
        case 'repair_access_conflict': return t('alwaysOnLookAfter.repair.refusals.conflict', { machine });
        case 'repair_access_apply_failed': return t('alwaysOnLookAfter.repair.refusals.notApplied', { machine });
        case 'needs_attendance': return t('alwaysOnLookAfter.repair.refusals.unanswered');
        case 'cancelled': return t('alwaysOnLookAfter.repair.refusals.stopped');
        case 'uncertain':
        case 'outcome_unknown': return t('alwaysOnLookAfter.repair.unclear');
        default: return resolveActionExecutionErrorMessage({ code }, t('common.requestFailed'));
    }
}

/** Until when the Home waits for the server's return, or that it didn't come back in time. */
function returnLine(state: MachineRepairState, { machine }: MachineRepairNames): string | null {
    if (!state.awaiting) return null;
    if (state.dueAt === undefined) return t('alwaysOnLookAfter.repair.waiting', { machine });
    const time = formatHappierAsOfTime(state.dueAt, Date.now(), getPreferredLanguage());
    return state.dueAt > Date.now() ? t('alwaysOnLookAfter.repair.waitingUntil', { machine, time })
        : t('alwaysOnLookAfter.repair.notBack', { machine, time });
}

/** What the last press did and what the Home waits for now; null when there is nothing to say. */
export function machineRepairResultLine(input: Readonly<{ state: MachineRepairState; press: MachineRepairPress | null; online: boolean }>,
    names: MachineRepairNames): string | null {
    const { state, press, online } = input;
    if (press?.kind === 'running') return t(press.approvalPending ? 'alwaysOnLookAfter.repair.approvalPending'
        : press.command === 'reboot' ? 'alwaysOnLookAfter.repair.rebooting' : 'alwaysOnLookAfter.repair.restarting');
    if (press?.kind === 'refused') return machineRepairRefusalLine(press.code, names);
    const outcome = press?.effect.outcome;
    const cleanup = press?.effect.cleanupWarning ? t('alwaysOnLookAfter.repair.cleanupLeft', { home: names.home }) : null;
    const say = (...lines: readonly (string | null)[]) => [...lines, cleanup].filter(Boolean).join(' ') || null;
    switch (outcome) {
        case 'ssh_unavailable': return say(t('alwaysOnLookAfter.repair.notReached', { home: names.home }));
        case 'custody_unavailable': return say(t('alwaysOnLookAfter.repair.keyUnavailable', { home: names.home }));
        // The row itself says these: the Home stopped using the access.
        case 'host_key_changed':
        case 'authentication_failed': return say();
        case 'service_failed':
        case 'service_inactive': return say(t('alwaysOnLookAfter.repair.serviceDown'), returnLine(state, names));
    }
    const waiting = returnLine(state, names);
    if (!waiting && online) return outcome ? say(t('alwaysOnLookAfter.repair.backOnline', { machine: names.machine })) : null;
    if (outcome === 'service_active') return say(t('alwaysOnLookAfter.repair.serviceRuns'), waiting);
    if (outcome === 'dispatched') return say(t('alwaysOnLookAfter.repair.rebootSent'), waiting);
    if (outcome === 'uncertain') return say(t('alwaysOnLookAfter.repair.unclear'), waiting);
    // Opened again while the Home still waits.
    return say(state.serviceFailureConfirmed ? t('alwaysOnLookAfter.repair.serviceDown') : null, waiting);
}
