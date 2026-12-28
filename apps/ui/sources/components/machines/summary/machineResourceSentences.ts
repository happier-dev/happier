import {
    MachinePublishedResourceSummaryV1Schema,
    type MachinePublishedResourceSummaryV1,
    type MachineResourceAttentionV1,
    type MachineResourceAutomaticActionV1,
    type MachineResourceReasonV1,
} from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { resolveMachineVitalsNextStepsV1, type MachineVitalsNavigationStepV1 } from '@happier-dev/protocol/machines/vitals/resolveMachineVitalsNextStepsV1';

import { machineVitalsStepTab } from '@/components/machines/page/machinePageHref';
import type { MachinePageTabParams } from '@/components/machines/page/machinePageTabQuery';
import { machineDiskName, readMachineDiskLabel } from '@/components/machines/storage/storageViewModel';
import type { MachineResourceAvailability } from '@/sync/domains/machines/resources/useMachineResourceSummary';
import { t } from '@/text';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

/**
 * The one owner of every machine sentence (MPG-28): the fleet title and its description, a machine's
 * sentence under its name, the rail tooltip, the needs-you rows and the attention items. Pure, over plan
 * 20's published attention (never a number re-read here), with whole-sentence keys per locale.
 */

/** A machine's published resource summary (daemonState `resources`), read through its schema; `null` when it publishes none. */
export function readMachinePublishedResources(daemonState: unknown): MachinePublishedResourceSummaryV1 | null {
    const resources = typeof daemonState === 'object' && daemonState !== null && 'resources' in daemonState
        ? (daemonState as { resources?: unknown }).resources : null;
    const parsed = MachinePublishedResourceSummaryV1Schema.safeParse(resources);
    return parsed.success ? parsed.data : null;
}

/**
 * One machine as the sentences name it. `failingServices` is its published managed-services count, the same fact its
 * row's Work cell shows in rose ("8 failing"), so no sentence calls a machine calm while its row says it is failing.
 */
export type MachineAttentionSubject = Readonly<{ name: string; attention: MachineResourceAttentionV1; failingServices?: number }>;

export type MachineAttentionTone = 'calm' | 'look' | 'needs_you';

const attentionPriority = (level: MachineResourceReasonV1['level']): number => level === 'needs_you' ? 0 : 1;

/** The reason a machine is listed first: its worst reason (needs you before worth a look, then the oldest). */
export function selectHeadlineReason(attention: MachineResourceAttentionV1): MachineResourceReasonV1 | null {
    let headline: MachineResourceReasonV1 | null = null;
    for (const reason of attention.reasons) {
        if (headline === null || (attentionPriority(reason.level) - attentionPriority(headline.level) || reason.since - headline.since) < 0) {
            headline = reason;
        }
    }
    return headline;
}

const LIMIT_NOUN_KEYS = {
    files: 'machineAttention.limits.files',
    ptys: 'machineAttention.limits.ptys',
    processes: 'machineAttention.limits.processes',
    inotify: 'machineAttention.limits.inotify',
} as const;

/**
 * The value a row shows beside its attention word: the figure of the metric that needs attention ("Short on memory ·
 * 82%"), which the word labels. A limit has no instrument; without a reading there is no value yet.
 */
export function describeMachineAttentionFigure(reason: MachineResourceReasonV1,
    figures: Readonly<Record<'cpu' | 'memory' | 'disk' | 'network', Readonly<{ figure: string | null }>>> | null): string | null {
    if (!figures || reason.metric === 'limits') return null;
    return figures[reason.metric].figure;
}

/** The reason in a word or two, for where there is no room for a sentence ("Short on memory", "/data nearly full"). */
export function describeMachineAttentionWord(reason: MachineResourceReasonV1, form: 'full' | 'compact' = 'full'): string {
    switch (reason.kind) {
        case 'memory_pressure':
            return reason.pressure === 'critical' ? t('machineAttention.words.memoryCritical') : t('machineAttention.words.memoryElevated');
        case 'disk_nearly_full':
            if (form === 'compact' && readMachineDiskLabel({ label: reason.volumeLabel }) === null) return t('machineVitals.alerts.disk.title');
            return t('machineAttention.words.diskNearlyFull', { volume: machineDiskName({ label: reason.volumeLabel }) });
        case 'disk_full':
            return t('machineAttention.words.diskFull', { volume: machineDiskName({ label: reason.volumeLabel }) });
        case 'limit_reached':
            return t('machineAttention.words.limitReached', { limit: t(LIMIT_NOUN_KEYS[reason.limit]) });
        case 'guard_out_of_steps':
            return t('machineAttention.words.guardOutOfSteps');
    }
}

/** The reason as a sentence about the machine ("edge-1 is short on memory", "nl2's /data is nearly full"). */
export function describeMachineReasonPhrase(name: string, reason: MachineResourceReasonV1): string {
    switch (reason.kind) {
        case 'memory_pressure':
            return reason.pressure === 'critical'
                ? t('machineAttention.phrases.memoryCritical', { machine: name })
                : t('machineAttention.phrases.memoryElevated', { machine: name });
        case 'disk_nearly_full':
            return t('machineAttention.phrases.diskNearlyFull', { machine: name, volume: machineDiskName({ label: reason.volumeLabel }, 'sentence') });
        case 'disk_full':
            return t('machineAttention.phrases.diskFull', { machine: name, volume: machineDiskName({ label: reason.volumeLabel }, 'sentence') });
        case 'limit_reached':
            return t('machineAttention.phrases.limitReached', { machine: name, limit: t(LIMIT_NOUN_KEYS[reason.limit]) });
        case 'guard_out_of_steps':
            return t('machineAttention.phrases.guardOutOfSteps', { machine: name });
    }
}

/** "6 min", "2 h", "3 d": how long a reason has held. */
export function formatAttentionDuration(sinceMs: number, nowMs: number): string {
    return projectAttentionDuration(sinceMs, nowMs).label;
}

function projectAttentionDuration(sinceMs: number, nowMs: number) {
    const minutes = Math.max(1, Math.round((nowMs - sinceMs) / 60_000));
    const projection = (unit: 'minutes' | 'hours' | 'days', count: number, nextMinutes: number) => ({
        label: t(`machineAttention.duration.${unit}`, { count }),
        // The minute bucket rounds at its half-minute, including the transitions to hours and days.
        nextRefreshAtMs: sinceMs + (nextMinutes - 0.5) * 60_000,
    });
    if (minutes < 60) return projection('minutes', minutes, minutes + 1);
    const hours = Math.round(minutes / 60);
    if (hours < 48) return projection('hours', hours, (hours + 0.5) * 60);
    const days = Math.round(hours / 24);
    return projection('days', days, ((days + 0.5) * 24 - 0.5) * 60);
}

/** The one line of detail under a needs-you reason ("Swapping for 6 min.", "412 of 1024 open files in use."). */
export function describeMachineReasonDetail(reason: MachineResourceReasonV1, nowMs: number): string {
    return projectMachineReasonDetail(reason, nowMs).label;
}

function projectMachineReasonDetail(reason: MachineResourceReasonV1, nowMs: number): Readonly<{
    label: string;
    nextRefreshAtMs: number | null;
}> {
    switch (reason.kind) {
        case 'memory_pressure': {
            const duration = projectAttentionDuration(reason.since, nowMs);
            return { label: t(reason.swapping ? 'machineAttention.details.swapping' : 'machineAttention.details.pressure',
                { duration: duration.label }), nextRefreshAtMs: duration.nextRefreshAtMs };
        }
        case 'disk_nearly_full':
        case 'disk_full': {
            const duration = projectAttentionDuration(reason.since, nowMs);
            return { label: t('machineAttention.details.disk', { duration: duration.label }), nextRefreshAtMs: duration.nextRefreshAtMs };
        }
        case 'limit_reached':
            return { label: t('machineAttention.details.limit', { used: reason.used, max: reason.max, limit: t(LIMIT_NOUN_KEYS[reason.limit]) }),
                nextRefreshAtMs: null };
        case 'guard_out_of_steps':
            return { label: t('machineAttention.details.guardOutOfSteps'), nextRefreshAtMs: null };
    }
}

/**
 * The line under a Needs-you row named for a resource reason: the reason's detail, then the services it shows failing,
 * so a machine listed for its memory still counts its failing services where it is listed (TH MB-2).
 */
export function describeMachineLookDetail(subject: MachineAttentionSubject, reason: MachineResourceReasonV1, nowMs: number): string {
    const failing = subject.failingServices ?? 0;
    return [describeMachineReasonDetail(reason, nowMs),
        failing > 0 ? t('machineAttention.words.servicesFailing', { count: failing }) : null].filter(Boolean).join(' · ');
}

/** A reason's one action: the tab it opens (the tolerant tab reader shows Overview until that tab exists). */
export function resolveMachineReasonAction(reason: MachineResourceReasonV1): Readonly<{ label: string; tab: MachinePageTabParams }> {
    return describeMachineReasonAction(reason, resolveMachineVitalsNextStepsV1(reason)[0]);
}

export function describeMachineReasonAction(reason: MachineResourceReasonV1, step: MachineVitalsNavigationStepV1): Readonly<{ label: string; tab: MachinePageTabParams }> {
    return {
        label: t(step === 'review_processes' ? 'machineAttention.actions.reviewProcesses' : 'machineAttention.actions.freeUpSpace'),
        tab: machineVitalsStepTab(step, reason.kind, 'volumeId' in reason ? reason.volumeId : null),
    };
}

export type MachineAttentionRank = Readonly<{ priority: number; since: number; name: string }>;

export function readMachineAttentionRank({ attention, name }: MachineAttentionSubject): MachineAttentionRank | null {
    if (attention.level === 'calm') return null;
    const headline = selectHeadlineReason(attention);
    return headline && { priority: attentionPriority(attention.level), since: headline.since, name };
}

export function compareMachineAttentionRanks(left: MachineAttentionRank, right: MachineAttentionRank): number {
    return left.priority - right.priority || left.since - right.since || left.name.localeCompare(right.name);
}

/** The subjects that need a look or need you, worst first (needs you, then the longest-standing). */
export function selectAttentionSubjects<T extends MachineAttentionSubject>(subjects: readonly T[]): readonly T[] {
    return subjects.flatMap(subject => {
        const rank = readMachineAttentionRank(subject);
        return rank === null ? [] : [{ subject, rank }];
    }).sort((left, right) => compareMachineAttentionRanks(left.rank, right.rank)).map(({ subject }) => subject);
}

/**
 * The machines that need a look, worst first: a resource reason, then services its row shows failing (TH D-H, MB-2).
 * The fleet sentences, the Needs-you list and the "need a look" count all read this one selection.
 */
export function selectFleetLookSubjects<T extends MachineAttentionSubject>(
    subjects: readonly T[], attention: readonly T[] = selectAttentionSubjects(subjects),
): readonly T[] {
    return appendFleetServiceLookSubjects(attention, subjects.filter(hasFleetFailingServices));
}

export function hasFleetFailingServices(subject: Pick<MachineAttentionSubject, 'failingServices'>): boolean {
    return (subject.failingServices ?? 0) > 0;
}

/** Resource reasons lead and service-only subjects follow in roster order. */
export function appendFleetServiceLookSubjects<T>(ranked: readonly T[], services: readonly T[]): readonly T[] {
    if (services.length === 0) return ranked;
    const named = new Set(ranked);
    return [...ranked, ...services.filter(subject => !named.has(subject))];
}

type FleetLookSource =
    | Readonly<{ lookSubjects: readonly MachineAttentionSubject[] }>
    | Readonly<{ lookCount: number; lookSubject?: MachineAttentionSubject }>
    | Readonly<{ subjects: readonly MachineAttentionSubject[]; rankedAttention?: readonly MachineAttentionSubject[] }>;

function readFleetLook(source: FleetLookSource): Readonly<{ count: number; subject?: MachineAttentionSubject }> {
    if ('lookCount' in source) return { count: source.lookCount, subject: source.lookSubject };
    const subjects = 'lookSubjects' in source ? source.lookSubjects : selectFleetLookSubjects(source.subjects, source.rankedAttention);
    return { count: subjects.length, subject: subjects[0] };
}

/**
 * The fleet in one title (All machines, the popover, the phone Settings row): "2 machines need a look",
 * "edge-1 is short on memory", "eadc has 8 failing services", "All calm". With no coverage or issue, the surface keeps its plain title.
 */
export function describeFleetTitle(input: FleetLookSource & Readonly<{ reportingCount: number }>): string | null {
    const look = readFleetLook(input);
    return input.reportingCount === 0 && look.count === 0 ? null : describeFleetLookTitle(look);
}

function describeFleetLookTitle({ count, subject }: ReturnType<typeof readFleetLook>): string {
    if (count === 0) return t('machineAttention.fleet.calm');
    if (count === 1 && subject) {
        const reason = selectHeadlineReason(subject.attention);
        return reason ? describeMachineReasonPhrase(subject.name, reason)
            : t('machineAttention.phrases.servicesFailing', { machine: subject.name, count: subject.failingServices ?? 0 });
    }
    return t('machineAttention.fleet.count', { count });
}

/**
 * The sentence under the fleet title: only how the others online are. The title counts or names the machines
 * that need a look and the Needs-you rows beneath name each with its reason, so the sentence never names them again.
 */
export function describeFleetDescription(input: FleetLookSource & Readonly<{
    reportingCount: number; onlineCount: number; nowMs: number;
}>): string | null {
    if (input.reportingCount === 0) return null;
    const lookCount = readFleetLook(input).count;
    const calmOnline = Math.max(0, input.onlineCount - lookCount);
    if (calmOnline === 0) return null;
    return lookCount === 0
        ? t('machineAttention.fleet.allOnlineCalm', { count: calmOnline })
        : t('machineAttention.fleet.otherOnlineCalm', { count: calmOnline });
}

/** What the guard did, as one line ("Guard freed 410 MB on edge-1"). */
export function describeAutomaticAction(action: MachineResourceAutomaticActionV1, machineName: string): string {
    if (action.facts.freedBytes !== undefined) {
        return t('machineAttention.guard.freed', { machine: machineName, amount: formatAppDataBytes(action.facts.freedBytes, { kind: 'memory' }) });
    }
    switch (action.kind) {
        case 'stopped_session': return t('machineAttention.guard.stoppedSession', { machine: machineName });
        case 'closed_browser': return t('machineAttention.guard.closedBrowser', { machine: machineName });
        case 'stopped_service': return t('machineAttention.guard.stoppedService', { machine: machineName });
        case 'stopped_left_behind': return t('machineAttention.guard.stoppedLeftBehind', { machine: machineName });
    }
}

/**
 * The rail icon's tooltip and accessible name after "Machines" (R4): the machine and its reason when one
 * needs you or is worth a look, a count when several need you, what the guard did, else presence.
 */
export function describeMachinesRailTooltip(input: Readonly<{
    /** How many machines need you now. */
    needsYouCount: number;
    /** The one machine named: the one that needs you, or the one worth a look. */
    subject: Readonly<{ name: string; reason: MachineResourceReasonV1 }> | null;
    guard: Readonly<{ action: MachineResourceAutomaticActionV1; machineName: string }> | null;
    presence: string | null;
}>): string | null {
    if (input.needsYouCount > 1) return t('machineAttention.rail.needYouCount', { count: input.needsYouCount });
    if (input.subject) return describeMachineReasonPhrase(input.subject.name, input.subject.reason);
    if (input.guard) return describeAutomaticAction(input.guard.action, input.guard.machineName);
    return input.presence;
}

/**
 * A machine's sentence under its name (R2): "Short on memory. Swapping for 6 min. 2 sessions working."
 * The lead is toned only when the machine needs a look; a calm machine reads "Calm. 3 sessions working."
 * `null` when the machine publishes no resources (the header keeps its description).
 */
export function describeMachineSentence(input: Readonly<{
    attention: MachineResourceAttentionV1 | null;
    working: number;
    nowMs: number;
    /** "71 GB free of 128", when the held summary knows it. */
    memoryFact?: string | null;
    online?: boolean;
    /** A change on it waits for the administrator password; said while nothing about the machine itself needs a look. */
    waitsForPassword?: boolean;
    /** The existing presence owner supplies the offline/last-seen line. */
    offlineLine?: string;
    /** A known last sighting means the presence row already carries the offline fact. */
    offlineSinceAt?: number | null;
}>): Readonly<{ lead: string; rest: string; tone: MachineAttentionTone; nextRefreshAtMs: number | null }> | null {
    if (input.online === false) return typeof input.offlineSinceAt === 'number' ? {
        lead: t('machineDetailPage.offlineSentence'), rest: '',
        tone: 'calm', nextRefreshAtMs: null,
    } : {
        lead: input.offlineLine ?? t('machineDetailPage.offline'), rest: '', tone: 'calm', nextRefreshAtMs: null,
    };
    if (!input.attention) return null;
    const work = input.working > 0 ? t('machineAttention.machine.working', { count: input.working }) : t('machineAttention.machine.idle');
    const reason = selectHeadlineReason(input.attention);
    if (!reason || input.attention.level === 'calm') {
        const rest = input.memoryFact ? t('machineAttention.machine.calmWithMemory', { work, memory: input.memoryFact }) : work;
        if (input.waitsForPassword) return { lead: t('machineAttention.machine.waitsForPassword'), rest: work, tone: 'needs_you', nextRefreshAtMs: null };
        return { lead: t('machineAttention.machine.calmLead'), rest, tone: 'calm', nextRefreshAtMs: null };
    }
    const detail = projectMachineReasonDetail(reason, input.nowMs);
    return {
        lead: t('machineAttention.machine.lead', { word: describeMachineAttentionWord(reason) }),
        rest: t('machineAttention.sentences', { first: detail.label, second: work }),
        tone: input.attention.level === 'needs_you' ? 'needs_you' : 'look',
        nextRefreshAtMs: detail.nextRefreshAtMs,
    };
}

/** The quiet word where a Machine's readings would otherwise stand. */
export function describeMissingMachineReadings(availability: MachineResourceAvailability | null, compact = true): string | null {
    if (availability?.kind === 'unavailable') return t('common.unavailable');
    if (availability?.kind !== 'not_reported') return null;
    return availability.reason === 'older_happier'
        ? t(compact ? 'machineSummary.olderHappierShort' : 'machineSummary.olderHappier')
        : t('machineSummary.unsupported');
}
