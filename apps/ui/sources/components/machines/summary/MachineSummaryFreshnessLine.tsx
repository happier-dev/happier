import * as React from 'react';

import type { PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { resolveServerScopedMachine, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { machineResourceStore } from '@/sync/domains/machines/resources/machineResourceStore';
import { readMachineMonitoringMode } from '@/sync/domains/machines/resources/useMachineMonitoringMode';
import { storage } from '@/sync/domains/state/storageStore';
import type { MachineResourceKey } from '@/sync/domains/machines/resources/machineRpc';
import { retryMachineResourceSummaries } from '@/sync/domains/machines/resources/retryMachineResourceSummaries';
import { readMachineResourceReadStatus, readMachineResourceStaleAt } from '@/sync/domains/machines/resources/machineResourceAvailability';
import { useMachineDaemonReadIdentities } from '@/sync/domains/machines/useMachineDaemonReadTarget';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

/**
 * How current the summaries a surface shows are, from the held answers themselves (no clock of its own: it
 * advances on store notifications and on render). `staleSince` is the oldest held sample of a summary that stopped
 * answering (MPG-18 stale, or a read that failed twice); `slow` is a first failed watch (M-15), every value kept;
 * `unread` is a Machine whose first read failed, so it has no value at all; `held` says any summary has arrived.
 * `retry` is the one recovery: it asks again only the Machines whose answer is missing, late or old.
 */
export function useMachineSummaryFreshness(machineKeys: readonly MachineResourceKey[]): Readonly<{
    staleSince: number | null;
    unread: MachineResourceKey | null;
    slow: boolean;
    held: boolean;
    retry: () => void;
}> {
    const identities = useMachineDaemonReadIdentities(machineKeys);
    const qualifiedKeys = React.useMemo(() => identities.filter(identity => identity.accountMatches).map(identity => identity.key), [identities]);
    const inputs = React.useMemo(() => qualifiedKeys.map(key => ({ ...key, view: 'summary' as const })), [qualifiedKeys]);
    const source = React.useMemo(() => createSummaryFreshnessSource(inputs), [inputs]);
    const freshness = React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
    const retry = React.useCallback(() => retryMachineResourceSummaries(qualifiedKeys.filter((_, index) => isBehind(inputs[index]!))), [inputs, qualifiedKeys]);
    return React.useMemo(() => ({ ...freshness, retry }), [freshness, retry]);
}

type SummaryInput = Parameters<typeof machineResourceStore.getState>[0];
type FreshnessFacts = Readonly<{ staleSince: number | null; unread: MachineResourceKey | null; slow: boolean; held: boolean }>;
const EMPTY_FRESHNESS: FreshnessFacts = { staleSince: null, unread: null, slow: false, held: false };

const OFF_SUMMARY_FRESHNESS = { sampledAt: null, staleAt: Infinity, status: undefined, unread: false } as const;

function readSummaryFreshness(input: SummaryInput) {
    const machine = resolveServerScopedMachine(storage.getState(), input.serverId, input.machineId);
    if (readMachineMonitoringMode(machine?.metadata ?? null) === 'off') return OFF_SUMMARY_FRESHNESS;
    const state = machineResourceStore.getState(input);
    // Account recovery belongs to the Machine's sign-in action.
    const status = state.failure?.recovery ? undefined : readMachineResourceReadStatus(state);
    return {
        sampledAt: state.summary?.sampledAt ?? null,
        staleAt: state.failure?.recovery ? Infinity : readMachineResourceStaleAt(state),
        status,
        unread: status === 'error' && !state.summary,
    };
}

function isBehind(input: SummaryInput): boolean {
    const row = readSummaryFreshness(input);
    return row.status !== undefined || isOverdue(input, row.staleAt, Date.now());
}

function isOverdue(input: SummaryInput, staleAt: number, now: number): boolean {
    // A held reading can age while its row is folded or out of view. Its age matters only while it is demanded.
    return now >= staleAt && machineResourceStore.hasLiveDemand(input);
}

/** Resource publications identify the one fact to replace. React consistency reads use the held sentence facts. */
function createSummaryFreshnessSource(inputs: readonly SummaryInput[]) {
    const rows = new Map<number, ReturnType<typeof readSummaryFreshness>>();
    const slow = new Set<number>();
    const unread = new Set<number>();
    const stale = new Map<number, number>();
    let nextExpiry = Infinity;
    let readAt = -Infinity;
    let oldest: number | null = null;
    let value = EMPTY_FRESHNESS;
    const publish = () => {
        const missing = unread.size > 0 ? inputs[Math.min(...unread)]! : null;
        if (value.staleSince !== oldest || value.unread !== missing || value.slow !== (slow.size > 0) || value.held !== (rows.size > 0)) {
            value = { staleSince: oldest, unread: missing, slow: slow.size > 0, held: rows.size > 0 };
        }
        return value;
    };
    const replace = (index: number, row: ReturnType<typeof readSummaryFreshness>, now: number) => {
        if (row.status === 'slow') slow.add(index);
        else slow.delete(index);
        if (row.unread) unread.add(index);
        else unread.delete(index);
        if (row.sampledAt === null) rows.delete(index);
        else rows.set(index, row);
        const previousStale = stale.get(index);
        const sampledAt = row.status === 'error' || isOverdue(inputs[index]!, row.staleAt, now) ? row.sampledAt : null;
        if (sampledAt === null) stale.delete(index);
        else stale.set(index, sampledAt);
        if (sampledAt === null && row.sampledAt !== null && now < row.staleAt) nextExpiry = Math.min(nextExpiry, row.staleAt);
        if (previousStale !== undefined && previousStale === oldest && previousStale !== sampledAt) {
            oldest = null;
            for (const sampledAt of stale.values()) oldest = oldest === null ? sampledAt : Math.min(oldest, sampledAt);
        } else if (sampledAt !== null) {
            oldest = oldest === null ? sampledAt : Math.min(oldest, sampledAt);
        }
    };
    const expire = (now: number) => {
        if (now >= nextExpiry || now < readAt) {
            // A real time transition can expire several facts together. No timer owns the header.
            nextExpiry = Infinity;
            stale.clear();
            oldest = null;
            for (const [index, row] of rows) replace(index, row, now);
        }
        readAt = now;
        return publish();
    };
    const attach = () => {
        const now = Date.now();
        rows.clear();
        slow.clear();
        unread.clear();
        stale.clear();
        nextExpiry = Infinity;
        oldest = null;
        readAt = now;
        inputs.forEach((input, index) => replace(index, readSummaryFreshness(input), now));
        return publish();
    };
    attach();
    return {
        getSnapshot() { return expire(Date.now()); },
        subscribe(listener: () => void) {
            const stops = inputs.flatMap((input, index) => {
                const update = () => {
                    const before = value;
                    const now = Date.now();
                    replace(index, readSummaryFreshness(input), now);
                    if (expire(now) !== before) listener();
                };
                return [machineResourceStore.observe(input, update), subscribeServerScopedMachineTargets(storage.getState, [input], update)];
            });
            // Catch publications between render and attachment.
            const before = value;
            if (attach() !== before) listener();
            return () => { for (const stop of stops) stop(); };
        },
    };
}

/** One failed Machine is named, so a fleet's line never reads as if all of it were unavailable. */
function useUnreadText(unread: MachineResourceKey | null): string | null {
    const name = useServerScopedMachineLabel(unread?.serverId, unread?.machineId);
    if (unread === null) return null;
    return name ? t('machineVitals.states.unreadableTitle', { machine: name }) : t('common.unavailable');
}

/**
 * A page header's freshness facts for the summaries it shows (MPG-11, §13 rule 9): "Live" while they answer,
 * "As of 10:42 · Retry" once they stopped, the Machine it can't read at all with Retry, "Slow to answer · Retry" after a first failed watch; nothing until a
 * summary has arrived, or when the page shows none (no keys).
 */
export function useMachineSummaryFreshnessFacts(machineKeys: readonly MachineResourceKey[], testIDPrefix: string): readonly PageHeaderMetaFact[] {
    const { staleSince, unread, slow, held, retry } = useMachineSummaryFreshness(machineKeys);
    const unreadText = useUnreadText(unread);
    return React.useMemo((): readonly PageHeaderMetaFact[] => {
        const retryFact: PageHeaderMetaFact = { key: 'retry', text: t('common.retry'), onPress: retry, accessibilityLabel: t('common.retry'), testID: `${testIDPrefix}.retry` };
        if (staleSince !== null) {
            return [{ key: 'freshness', text: t('surfaceState.asOf', { time: formatAsOfTime(staleSince) }), testID: `${testIDPrefix}.stale` }, retryFact];
        }
        if (unreadText !== null) return [{ key: 'freshness', text: unreadText, testID: `${testIDPrefix}.unread` }, retryFact];
        if (slow) return [{ key: 'freshness', text: t('machineSummary.slowReason'), testID: `${testIDPrefix}.slow` }, retryFact];
        return held ? [{ key: 'freshness', text: t('machineVitals.live'), testID: `${testIDPrefix}.live` }] : [];
    }, [held, retry, slow, staleSince, testIDPrefix, unreadText]);
}

/**
 * "As of 10:42 · Retry" while the summaries a surface shows stopped answering (MPG-18 stale, or a read that
 * failed twice): the oldest held sample's time and the one recovery, as the machine page's chip says it. A
 * first read that failed says Unavailable (a popover has no room for the Machine's name), and a first failed
 * watch is only "Slow to answer · Retry" with every value kept (M-15). Otherwise the surface's own line
 * (`fallback`) stands. The strips themselves dim one step; this line is the only words about it.
 * The chip gives way before Retry does, so it fits a 372 px popover in any locale.
 */
export function MachineSummaryFreshnessLine(props: Readonly<{ machineKeys: readonly MachineResourceKey[]; fallback: React.ReactNode }>) {
    const { staleSince, unread, slow, retry } = useMachineSummaryFreshness(props.machineKeys);
    if (staleSince === null && unread === null && !slow) return <>{props.fallback}</>;
    return (
        <SurfaceFreshnessLine
            testID="machines.summary.stale"
            presentation="chip"
            asOf={staleSince}
            reason={staleSince !== null ? '' : t(unread === null ? 'machineSummary.slowReason' : 'common.unavailable')}
            action={{ label: t('common.retry'), onPress: retry }}
        />
    );
}
