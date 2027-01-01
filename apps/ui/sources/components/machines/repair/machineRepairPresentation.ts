import { formatHappierAsOfTime } from '@happier-dev/plugin-ui/presentation';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { getPreferredLanguage, t } from '@/text';

import type { MachineRepairPress, MachineRepairState } from './useMachineRepair';

/** The server's own setting for administrator work is off; a person who manages it can turn it on. */
export const MACHINE_ADMINISTRATOR_ACCESS_OFF = 'mode_none';

export type MachineRepairNames = Readonly<{ home: string; machine: string }>;

/**
 * Why setting repair up or taking it off was refused, by the server or by the Home that would use it; null for a code
 * that isn't about this setup.
 */
export function machineRepairSetupRefusalLine(code: string, { home, machine }: MachineRepairNames): string | null {
    switch (code) {
        case 'broker_ssh_custody_unverified': return t('alwaysOnLookAfter.repair.refusals.oldRental');
        case 'broker_unavailable': return t('alwaysOnLookAfter.repair.refusals.privateBroker', { home });
        case 'ssh_unavailable': return t('alwaysOnLookAfter.repair.refusals.noConnection', { home });
        case 'target_invalid': return t('alwaysOnLookAfter.repair.refusals.address', { home });
        case 'management_off': return t('alwaysOnLookAfter.repair.refusals.notLookedAfter', { home, machine });
        case 'foreign_home': return t('alwaysOnLookAfter.repair.refusals.otherHome', { machine });
        case 'setup_stale':
        case 'target_mismatch':
        case 'setup_proof_invalid': return t('alwaysOnLookAfter.repair.refusals.changed');
        case 'custody_unavailable': return t('alwaysOnLookAfter.repair.keyUnavailable', { home });
        case 'host_key_changed': return t('alwaysOnLookAfter.repair.identityChanged', { home });
        case 'unsupported_repair_service': return t('alwaysOnLookAfter.repair.refusals.service', { machine });
        case 'unsupported_sshd_configuration': return t('alwaysOnLookAfter.repair.refusals.sshSettings', { machine });
        case MACHINE_ADMINISTRATOR_ACCESS_OFF: return t('projects.deployments.review.domainSetup.administratorOff', { machine });
        case 'sudo_unavailable': return t('alwaysOnLookAfter.repair.refusals.administrator', { machine });
        case 'repair_access_conflict': return t('alwaysOnLookAfter.repair.refusals.conflict', { machine });
        case 'repair_access_apply_failed': return t('alwaysOnLookAfter.repair.refusals.notApplied', { machine });
        default: return null;
    }
}

/** What a refusal of the Home, of the setup on the server, or of the first connection says. */
export function machineRepairRefusalLine(code: string, names: MachineRepairNames): string {
    const { home, machine } = names;
    const setup = machineRepairSetupRefusalLine(code, names);
    if (setup !== null) return setup;
    switch (code) {
        case 'machine_unavailable': return t('alwaysOnLookAfter.repair.refusals.machine', { home, machine });
        case 'machine_access_denied': return t('alwaysOnLookAfter.repair.refusals.access', { machine });
        case 'repair_off':
        case 'repair_unavailable': return t('alwaysOnLookAfter.repair.refusals.notSetUp');
        case 'authentication_failed': return t('machineMaintenance.repairAuthenticationFailed');
        case 'repair_in_progress': return t('alwaysOnLookAfter.repair.refusals.inProgress', { machine });
        case 'needs_attendance': return t('alwaysOnLookAfter.repair.refusals.unanswered');
        case 'cancelled': return t('alwaysOnLookAfter.repair.refusals.stopped');
        case 'uncertain':
        case 'outcome_unknown': return t('alwaysOnLookAfter.repair.unclear');
        default: return resolveActionExecutionErrorMessage({ code }, t('common.requestFailed'));
    }
}

/** Until when the Home waits for the server's return, or that it didn't come back in time. */
function returnLine(state: MachineRepairState, { machine }: MachineRepairNames): Readonly<{ text: string; overdue: boolean }> | null {
    if (state.dueAt === undefined) {
        return state.awaiting ? { text: t('alwaysOnLookAfter.repair.waiting', { machine }), overdue: false } : null;
    }
    const time = formatHappierAsOfTime(state.dueAt, Date.now(), getPreferredLanguage());
    return state.awaiting && state.dueAt > Date.now()
        ? { text: t('alwaysOnLookAfter.repair.waitingUntil', { machine, time }), overdue: false }
        : { text: t('alwaysOnLookAfter.repair.notBack', { machine, time }), overdue: true };
}

/**
 * What the last press did (`line`), then until when the Home waits for the server (`after`); null when there is
 * nothing to say. While nothing else is known, the wait is the line itself. `canReboot` is whether a reboot is offered
 * beside it, so the advice never names a button that isn't there.
 */
export function machineRepairResult(input: Readonly<{ state?: MachineRepairState; press: MachineRepairPress | null; online: boolean; canReboot: boolean }>,
    names: MachineRepairNames): Readonly<{ line: string; after: string | null }> | null {
    const { state, press, online } = input;
    if (press?.kind === 'running') return { after: null, line: t(press.approvalPending ? 'alwaysOnLookAfter.repair.approvalPending'
        : press.command === 'reboot' ? 'alwaysOnLookAfter.repair.rebooting' : 'alwaysOnLookAfter.repair.restarting') };
    if (press?.kind === 'refused') return { after: null, line: machineRepairRefusalLine(press.code, names) };
    const outcome = press?.effect.outcome;
    const serviceDown = t(input.canReboot ? 'alwaysOnLookAfter.repair.serviceDown' : 'alwaysOnLookAfter.repair.serviceDownNoReboot');
    const cleanup = press?.effect.cleanupWarning ? t('alwaysOnLookAfter.repair.cleanupLeft', { home: names.home }) : null;
    const back = state ? returnLine(state, names) : null;
    const say = (happened: string | null, wait: typeof back = null, guidance?: string) => {
        // That it didn't come back is what happened; how long it still has is the quieter sentence.
        const [line, ...after] = [[happened, wait?.overdue && wait.text].filter(Boolean).join(' '), wait?.overdue ? null : wait?.text, guidance, cleanup]
            .filter(Boolean);
        return line ? { line, after: after.join(' ') || null } : null;
    };
    switch (outcome) {
        case 'ssh_unavailable': return say(t('alwaysOnLookAfter.repair.notReached', { home: names.home }), null,
            t('alwaysOnLookAfter.repair.addressHint', { home: names.home }));
        case 'custody_unavailable': return say(t('alwaysOnLookAfter.repair.keyUnavailable', { home: names.home }));
        case 'host_key_changed':
        case 'authentication_failed': return say(machineRepairRefusalLine(outcome, names));
        case 'uncertain': {
            const unclear = t('alwaysOnLookAfter.repair.unclear');
            return !back && online ? say(t('alwaysOnLookAfter.repair.backOnline', { machine: names.machine }), null, unclear)
                : say(unclear, back);
        }
        case 'service_inactive': return say(serviceDown, back);
    }
    if (state?.broker && outcome === 'service_failed') return say(serviceDown, back);
    if (!back && online) return outcome ? say(t('alwaysOnLookAfter.repair.backOnline', { machine: names.machine })) : null;
    if (outcome === 'service_failed') return say(serviceDown, back);
    if (outcome === 'service_active') return say(t('alwaysOnLookAfter.repair.serviceRuns'), back);
    if (outcome === 'dispatched') return say(t('alwaysOnLookAfter.repair.rebootSent'), back);
    // Opened again while the Home still waits.
    return say(state?.serviceFailureConfirmed ? serviceDown : null, back);
}
