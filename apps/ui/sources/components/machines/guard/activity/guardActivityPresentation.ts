import { isMachineGuardRestorationWayBackV1, type MachineGuardActivityRowV1, type MachineGuardActivityWayBackV1 } from '@happier-dev/protocol/machines/guard/activityV1';

import { GuardKeepReasonV1Schema } from '@happier-dev/protocol/machines/guard/guardViewV1';

import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { describeMachineTerminalLabel } from '@/components/machines/terminal/machineTerminalTitle';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { t } from '@/text';

import { formatGuardClock, formatGuardDuration, guardKeepReasonLabel, guardLevelWord } from '../guardPresentation';

/**
 * One Activity receipt in words (lab `rg` G7, `RS.evt`): its icon, title, the bold figure (memory
 * or disk freed, or bytes in Trash), the reason, its tone (a decision is open, or something failed) and the
 * ways back. The receipt is the daemon's; nothing here re-derives what happened.
 */

export type GuardActivityTone = 'plain' | 'attention' | 'danger';

export type GuardActivityStartFailure = Readonly<{
    reasonKey: `machineGuard.activity.startFailure.${NonNullable<MachineGuardActivityRowV1['failure']>['reason']}`;
    nextStepKey: `machineGuard.activity.nextStep.${NonNullable<MachineGuardActivityRowV1['nextStep']>}` | null;
}>;

export type GuardActivityRowModel = Readonly<{
    id: string;
    at: number;
    icon: IconName;
    title: string;
    /** The bold amount: memory or disk freed, or bytes now in Trash. */
    figure: string | null;
    reason: string | null;
    /** Typed copy input for the shared row presenter; diagnostics never become its reason. */
    startFailure: GuardActivityStartFailure | null;
    tone: GuardActivityTone;
    undone: boolean;
    wayBack: readonly MachineGuardActivityWayBackV1[];
}>;

function subjectTitle(entry: MachineGuardActivityRowV1, machineName?: string): string {
    const subject = entry.subject;
    if (!subject) return t('machineGuard.activity.kinds.something');
    switch (subject.kind) {
        case 'session': return subject.title ?? t('session.untitled');
        case 'service': return subject.label;
        case 'terminal': return describeMachineTerminalLabel(subject, machineName ?? t('machine.thisMachineInSentence'));
        default: return t('machineGuard.activity.kinds.something');
    }
}

function title(entry: MachineGuardActivityRowV1, machineName?: string): string {
    const subject = entry.subject;
    switch (entry.kind) {
        case 'stopped_session':
            return t('machineGuard.activity.kinds.stoppedSession', { title: subjectTitle(entry, machineName) });
        case 'closed_browser': return t('machineGuard.activity.kinds.closedBrowser');
        case 'stopped_service': return t('machineGuard.activity.kinds.stoppedService', { label: subjectTitle(entry, machineName) });
        case 'stopped_left_behind':
            return t('machineGuard.activity.kinds.stoppedLeftBehind', { count: subject?.kind === 'processes' ? subject.count : 1 });
        case 'out_of_steps': return t('machineGuard.activity.kinds.outOfSteps');
        case 'stop_failed': return t('machineGuard.activity.kinds.stopFailed', { label: subjectTitle(entry, machineName) });
        case 'kept_running': return t('machineGuard.activity.kinds.keptRunning', { title: subjectTitle(entry, machineName) });
        case 'ceiling_near': return t('machineGuard.activity.kinds.ceilingNear', { title: subjectTitle(entry, machineName) });
        case 'ceiling_reached': return t('machineGuard.activity.kinds.ceilingReached', { title: subjectTitle(entry, machineName) });
        case 'system_oom_kill': return t('machineGuard.activity.kinds.systemOomKill');
        case 'trash_moved': return t('machineGuard.activity.kinds.trashMoved', { count: subject?.kind === 'trash' ? subject.items : 1 });
        case 'trash_emptied': return t('machineGuard.activity.kinds.trashEmptied');
        case 'closed_terminal':
            return t('machineGuard.activity.kinds.closedTerminal', { label: subjectTitle(entry, machineName),
                duration: formatGuardDuration(subject?.kind === 'terminal' ? subject.idleMs : 0) });
        case 'housekeeping': return subject?.kind === 'housekeeping' && subject.agentSessions
            ? t('machineStorage.localHistory.cleanupActivity', { count: subject.agentSessions })
            : t('machineGuard.activity.kinds.housekeeping');
        case 'start_failed': return t('machineGuard.activity.kinds.startFailed', { label: subjectTitle(entry, machineName) });
        case 'undone': return t('machineGuard.activity.kinds.undone');
    }
}

const ICONS: Readonly<Record<MachineGuardActivityRowV1['kind'], IconName>> = {
    stopped_session: 'moon', closed_browser: 'globe', stopped_service: 'stop', stopped_left_behind: 'tree-structure',
    out_of_steps: 'warning-circle', stop_failed: 'x-circle', kept_running: 'check', ceiling_near: 'speedometer',
    ceiling_reached: 'speedometer', system_oom_kill: 'x-circle', trash_moved: 'trash', trash_emptied: 'trash',
    closed_terminal: 'terminal', housekeeping: 'archive', start_failed: 'x-circle', undone: 'arrow-arc-left',
};

/** The machine's own codes for what it didn't stop ("activity_changed", or one per process); never shown as they are. */
function noteCodes(entry: MachineGuardActivityRowV1): readonly string[] {
    return entry.note ? entry.note.split(', ') : [];
}

/** Why Guard left it running on purpose; null when the stop itself failed or the reason isn't known here. */
function leftRunningReason(entry: MachineGuardActivityRowV1): string | null {
    const [code, ...others] = new Set(noteCodes(entry));
    if (entry.kind !== 'stop_failed' || others.length > 0) return null;
    if (code === 'activity_changed') return t('machineGuard.activity.because.activity_changed');
    const kept = GuardKeepReasonV1Schema.safeParse(code);
    return kept.success && kept.data !== 'stop_failed'
        ? t('machineGuard.activity.because.left_running', { reason: guardKeepReasonLabel(kept.data) }) : null;
}

function reason(entry: MachineGuardActivityRowV1): string | null {
    if (entry.undoneAt !== undefined) return t('machineGuard.activity.undoneAt', { time: formatGuardClock(entry.undoneAt) });
    if (entry.kind === 'start_failed') return null;
    const parts: string[] = [];
    if (entry.kind === 'stop_failed') parts.push(leftRunningReason(entry) ?? t('machineGuard.activity.because.stop_failed'));
    else if (entry.kind === 'system_oom_kill' && entry.subject?.kind === 'session') parts.push(t('machineGuard.activity.because.system_oom_kill'));
    else if (entry.kind === 'kept_running') parts.push(t('machineGuard.activity.because.kept_running'));
    else if (entry.rule === 'memory_guard' && entry.trigger) {
        parts.push(t('machineGuard.activity.trigger', { level: guardLevelWord(entry.trigger.level), duration: formatGuardDuration(entry.at - entry.trigger.sinceMs) }));
        if (entry.step) parts.push(t('machineGuard.activity.stepN', { step: entry.step }));
    } else if (entry.kind === 'ceiling_near') {
        // A notice, not a stop: the Session is still running, so it never borrows the stopped-at-ceiling reason.
        parts.push(t('machineGuard.activity.because.ceiling_near'));
    } else if (entry.rule === 'idle_sessions' || entry.rule === 'left_behind' || entry.rule === 'ceiling'
        || entry.rule === 'approved_proposal' || entry.rule === 'idle_terminals') {
        parts.push(t(`machineGuard.activity.because.${entry.rule}`));
    }
    const skipped = entry.kind === 'stopped_left_behind' ? noteCodes(entry).length : 0;
    if (skipped > 0) parts.push(t('machineProcesses.results.skipped', { count: skipped, reason: guardKeepReasonLabel('stop_failed') }));
    if (entry.outcome === 'did_not_help') parts.push(t('machineGuard.activity.didNotHelp'));
    return parts.length > 0 ? parts.join(' · ') : null;
}

/** Freed disk receipts and stopped-process memory use the same classification in every projection. */
function freedQuantityKind(entry: MachineGuardActivityRowV1): 'storage' | 'memory' {
    return entry.kind === 'housekeeping' || entry.kind === 'trash_emptied' || entry.kind === 'trash_moved' ? 'storage' : 'memory';
}

function figure(entry: MachineGuardActivityRowV1): string | null {
    if (entry.freedBytes !== undefined && entry.freedBytes > 0) {
        return t('machineGuard.activity.freed', { amount: formatMachineBytes(entry.freedBytes, freedQuantityKind(entry)) });
    }
    if (entry.inTrashBytes !== undefined && entry.inTrashBytes > 0) return t('machineGuard.activity.inTrash', { amount: formatMachineBytes(entry.inTrashBytes, 'storage') });
    return null;
}

function tone(entry: MachineGuardActivityRowV1): GuardActivityTone {
    if (entry.outcome === 'failed' || entry.kind === 'stop_failed' || entry.kind === 'start_failed' || entry.kind === 'system_oom_kill') return 'danger';
    if (entry.outcome === 'did_not_help' || entry.kind === 'out_of_steps' || entry.kind === 'ceiling_reached') return 'attention';
    return 'plain';
}

export function describeGuardActivityRow(entry: MachineGuardActivityRowV1, machineName?: string): GuardActivityRowModel {
    const undone = entry.undoneAt !== undefined;
    return {
        id: entry.id, at: entry.at, icon: ICONS[entry.kind], title: title(entry, machineName), figure: undone ? null : figure(entry),
        reason: reason(entry), tone: undone ? 'plain' : tone(entry), undone,
        startFailure: entry.kind === 'start_failed' && entry.failure ? {
            reasonKey: `machineGuard.activity.startFailure.${entry.failure.reason}`,
            nextStepKey: entry.nextStep ? `machineGuard.activity.nextStep.${entry.nextStep}` : null,
        } : null,
        // An undone receipt has no way back left to take, and what was left running never stopped.
        wayBack: undone || leftRunningReason(entry) !== null ? [] : entry.wayBack ?? [],
    };
}

export function guardWayBackLabel(item: MachineGuardActivityWayBackV1): string {
    return t(`machineGuard.activity.wayBack.${item.label}`);
}

/** A restoration (Resume, Start again, Reopen, Undo) goes back through the receipt's Undo; others run their own Action. */
export const isGuardRestoration = isMachineGuardRestorationWayBackV1;

/** Calendar-day groups, newest first, with what each day freed (lab G7 "Today 14.0 GB of memory freed · 6.4 GB in Trash"). */
export function groupGuardActivityByDay(entries: readonly MachineGuardActivityRowV1[]): readonly Readonly<{
    dayStart: number;
    entries: readonly MachineGuardActivityRowV1[];
    freedMemoryBytes: number;
    inTrashBytes: number;
}>[] {
    const startOf = (at: number) => { const date = new Date(at); date.setHours(0, 0, 0, 0); return date.getTime(); };
    const groups = new Map<number, MachineGuardActivityRowV1[]>();
    for (const entry of entries.slice().sort((a, b) => b.at - a.at)) {
        const day = startOf(entry.at);
        groups.set(day, [...(groups.get(day) ?? []), entry]);
    }
    return [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([dayStart, dayEntries]) => ({
        dayStart, entries: dayEntries,
        freedMemoryBytes: dayEntries.reduce((sum, entry) => sum + (entry.undoneAt === undefined && freedQuantityKind(entry) === 'memory' ? entry.freedBytes ?? 0 : 0), 0),
        inTrashBytes: dayEntries.reduce((sum, entry) => sum + (entry.undoneAt === undefined ? entry.inTrashBytes ?? 0 : 0), 0),
    }));
}

/**
 * The Activity summary's figures (lab `rg` G7): memory freed by what Happier stopped, and what is in the
 * Trash now with its item count. Undone receipts don't count; a move the Trash has since emptied no longer
 * counts under "In Trash".
 */
export function summarizeGuardActivity(entries: readonly MachineGuardActivityRowV1[]): Readonly<{
    freedBytes: number;
    inTrashBytes: number;
    trashItems: number;
}> {
    let freedBytes = 0;
    let inTrashBytes = 0;
    let trashItems = 0;
    for (const entry of entries) {
        if (entry.undoneAt !== undefined) continue;
        if (freedQuantityKind(entry) === 'memory') freedBytes += entry.freedBytes ?? 0;
        if (entry.kind !== 'trash_moved' || (entry.inTrashBytes ?? 0) <= 0) continue;
        inTrashBytes += entry.inTrashBytes ?? 0;
        trashItems += entry.subject?.kind === 'trash' ? entry.subject.items : 0;
    }
    return { freedBytes, inTrashBytes, trashItems };
}
