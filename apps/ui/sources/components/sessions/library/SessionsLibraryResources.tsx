import * as React from 'react';
import { CollectionCellText } from '@happier-dev/plugin-ui';

import { readSessionResourceFigures } from '@/components/sessions/info/SessionAboutResources';
import { useSessionMachineControlTargetState } from '@/components/sessions/model/useSessionMachineTarget';
import { readSessionSummaryMetric, scopedMachineProcessesResourceKey,
    type ScopedMachineProcessesStoreKey, type SessionSummaryLiveTotal } from '@/sync/domains/machines/processes/machineProcessesStore';
import { useCapturedSessionSummaryRetirements, useMachineSessionSummary, useMachineSessionSummaryDemand } from '@/sync/domains/machines/processes/useMachineProcesses';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { normalizeCredentialScopeServerId, ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

export type SessionsLibraryResourceMetric = 'cpu' | 'memory';

type SortReadingTarget = Readonly<{
    rowKey: string;
    metric: SessionsLibraryResourceMetric;
    machineId: string;
    binding: ServerAccountScopeLifetime;
}>;
type SortReading = SortReadingTarget & Readonly<{
    serverId: string;
    sessionId: string;
    machineIsKnown: boolean;
    summaryKey: ScopedMachineProcessesStoreKey;
    value: number;
}>;
type SortReadings = Readonly<{
    delivered: Map<string, Partial<Record<SessionsLibraryResourceMetric, SortReading>>>;
    retire: (targets: readonly SortReadingTarget[]) => void;
}>;
type SessionsLibraryResourceSort = Readonly<{
    key: SessionsLibraryResourceMetric;
    direction: 'ascending' | 'descending';
    snapshot: ReadonlyMap<string, Readonly<{ value: number }>>;
}>;

/**
 * Sort by the readings delivered when the person sorted (lab r3b `t-sorthelp`): measured zero and partial figures are
 * numbers, a row without a reading goes last in either direction, and equal readings keep the library's own order.
 */
export function compareSessionsLibraryResource<Row extends Readonly<{ key: string; item: Readonly<{ type: string }> }>>(
    sort: SessionsLibraryResourceSort, fallback: (left: Row, right: Row) => number,
) {
    const valueOf = (row: Row) => row.item.type === 'session' ? sort.snapshot.get(row.key)?.value ?? null : null;
    return (left: Row, right: Row) => {
        if (left.item.type === 'header' || right.item.type === 'header') return fallback(left, right);
        const a = valueOf(left);
        const b = valueOf(right);
        if (a === null || b === null) return a === b ? fallback(left, right) : a === null ? 1 : -1;
        const delta = sort.direction === 'descending' ? b - a : a - b;
        return delta === 0 ? fallback(left, right) : delta;
    };
}

type ChosenSort = Omit<SessionsLibraryResourceSort, 'snapshot'> & Readonly<{
    snapshot: ReadonlyMap<string, SortReading>;
}>;

function accountMatches(reading: SortReading, accounts: ReadonlyMap<string, string> | undefined) {
    return !accounts || accounts.get(reading.serverId) === reading.binding.scope.accountId;
}

function retainEligibleSortReadings(chosen: ChosenSort | null, accounts: ReadonlyMap<string, string> | undefined, active: boolean) {
    if (!chosen?.snapshot.size) return chosen;
    if (!active) return { ...chosen, snapshot: new Map<string, SortReading>() };
    let snapshot: Map<string, SortReading> | undefined;
    for (const [rowKey, reading] of chosen.snapshot) {
        if (accountMatches(reading, accounts)) continue;
        snapshot ??= new Map(chosen.snapshot);
        snapshot.delete(rowKey);
    }
    return snapshot ? { ...chosen, snapshot } : chosen;
}

/** Sort only on user intent and retire individual captured inputs with their qualified target. */
export function useSessionsLibraryResourceSort<Row extends Readonly<{ key: string; item: Readonly<{ type: string }> }>>(
    accounts: ReadonlyMap<string, string> | undefined, fallback: (left: Row, right: Row) => number, presented = true,
) {
    const [chosen, setChosen] = React.useState<ChosenSort | null>(null);
    const current = React.useMemo(() => retainEligibleSortReadings(chosen, accounts, presented), [accounts, chosen, presented]);
    React.useLayoutEffect(() => {
        if (chosen !== current) {
            setChosen(previous => previous === chosen ? current : retainEligibleSortReadings(previous, accounts, presented));
        }
    }, [accounts, chosen, current, presented]);

    const [readings] = React.useState<SortReadings>(() => ({
        delivered: new Map(),
        retire(targets) {
            setChosen(previous => {
                if (!previous) return previous;
                let snapshot: Map<string, SortReading> | undefined;
                for (const { rowKey, metric, machineId, binding } of targets) {
                    const captured = previous.snapshot.get(rowKey);
                    if (captured?.metric !== metric || captured.machineId !== machineId || captured.binding !== binding) continue;
                    snapshot ??= new Map(previous.snapshot);
                    snapshot.delete(rowKey);
                }
                return snapshot ? { ...previous, snapshot } : previous;
            });
        },
    }));
    const order = React.useMemo(() => current ? compareSessionsLibraryResource(current, fallback) : fallback, [current, fallback]);
    const sort = React.useMemo(() => ({
        key: current?.key ?? '', direction: current?.direction ?? 'descending' as const,
        onChange: (key: string) => {
            if (key !== 'cpu' && key !== 'memory') return;
            const again = current?.key === key && current.direction === 'descending';
            const snapshot = new Map<string, SortReading>();
            for (const [rowKey, values] of readings.delivered) {
                const value = values[key];
                if (value?.binding.isCurrent() && accountMatches(value, accounts)) snapshot.set(rowKey, value);
            }
            setChosen({ key, direction: again ? 'ascending' : 'descending', snapshot });
        },
    }), [accounts, current, readings]);
    const capturedTargets = React.useMemo(() => {
        if (!current?.snapshot.size) return null;
        const groups = new Map<string, SortReading[]>();
        for (const reading of current.snapshot.values()) {
            const key = scopedMachineProcessesResourceKey(reading.summaryKey);
            const group = groups.get(key);
            if (group) group.push(reading);
            else groups.set(key, [reading]);
        }
        return [...groups].map(([key, captured]) =>
            <CapturedMachineSortInputs key={key} captured={captured} retire={readings.retire} />);
    }, [current, readings]);
    return { readings, order, sort, capturedTargets };
}

type RetireSortReadings = SortReadings['retire'];

/** The captured viewport reading uses the same availability decision once its cell scrolls away. */
function CapturedMachineSortInputs({ captured, retire }: Readonly<{ captured: readonly SortReading[]; retire: RetireSortReadings }>) {
    const { binding, summaryKey } = captured[0]!;
    const viewed = useHostActivelyViewed();
    const retired = useCapturedSessionSummaryRetirements(summaryKey, binding, captured, viewed);
    React.useLayoutEffect(() => {
        if (retired.length > 0) retire(retired);
    }, [retired, retire]);
    return <>{captured.map(reading => <CapturedSessionSortInput key={reading.rowKey} reading={reading} retire={retire} />)}</>;
}

function CapturedSessionSortInput({ reading, retire }: Readonly<{ reading: SortReading; retire: RetireSortReadings }>) {
    const target = useSessionMachineControlTargetState(reading.sessionId, reading.serverId);
    React.useLayoutEffect(() => {
        if (target.status === 'unavailable' || (target.status === 'ready' && target.machineId !== reading.machineId)) retire([reading]);
    }, [reading, retire, target]);
    return null;
}

function sameLiveResourceMetric(
    metric: 'cpuPercent' | 'memoryBytes', previous: SessionSummaryLiveTotal, next: SessionSummaryLiveTotal,
) {
    if (previous[metric] !== next[metric]) return false;
    // Unmeasured cells can speak the shared coverage reason. Compare the same reason the cell displays.
    const reason = (total: SessionSummaryLiveTotal) => readSessionResourceFigures(
        { reading: { state: 'live', total }, held: false, offline: false, refused: false, failure: undefined }, '',
    ).reason;
    return next[metric].state === 'known' || reason(previous) === reason(next);
}

const compareSessionResourceMetric = {
    cpu: (previous: SessionSummaryLiveTotal, next: SessionSummaryLiveTotal) => sameLiveResourceMetric('cpuPercent', previous, next),
    memory: (previous: SessionSummaryLiveTotal, next: SessionSummaryLiveTotal) => sameLiveResourceMetric('memoryBytes', previous, next),
};

type ResourceViewportSession = Readonly<{ rowKey: string; serverId: string; sessionId: string }>;

function sameResourceViewportSessions(
    previous: Readonly<{ sessions: readonly ResourceViewportSession[] }>,
    next: Readonly<{ sessions: readonly ResourceViewportSession[] }>,
): boolean {
    return previous.sessions.length === next.sessions.length
        && previous.sessions.every((session, index) => {
            const candidate = next.sessions[index]!;
            return session.rowKey === candidate.rowKey
                && session.serverId === candidate.serverId
                && session.sessionId === candidate.sessionId;
        });
}

/** The host supplies its fitted, physically visible Session set in one commit. Recycled cells have no demand. */
export const SessionsLibraryResourceViewport = React.memo(function SessionsLibraryResourceViewport(
    { sessions }: Readonly<{ sessions: readonly ResourceViewportSession[] }>,
) {
    const homes = React.useMemo(() => {
        const groups = new Map<string, ResourceViewportSession[]>();
        for (const session of sessions) {
            const group = groups.get(session.serverId);
            if (group) group.push(session);
            else groups.set(session.serverId, [session]);
        }
        return groups;
    }, [sessions]);
    const homeServerIds = React.useMemo(() => [...homes.keys()], [homes]);
    const scopes = useServerCredentialAccountScopeStates(homeServerIds);
    return <>{[...homes].map(([serverId, group]) => {
        const scope = scopes.get(normalizeCredentialScopeServerId(serverId));
        if (!scope) return null;
        // Entering rows use the same resolved Home as the outgoing rows in this commit.
        return <ServerCredentialAccountScopeBindingProvider key={serverId} serverId={serverId} state={scope}>
            {group.map(session => <SessionResourceDemand key={session.rowKey} {...session} />)}
        </ServerCredentialAccountScopeBindingProvider>;
    })}</>;
}, sameResourceViewportSessions);

const SessionResourceDemand = React.memo(function SessionResourceDemand({ serverId, sessionId }: ResourceViewportSession) {
    const target = useSessionMachineControlTargetState(sessionId, serverId);
    return target.status === 'ready' ? <MachineSessionResourceDemand serverId={serverId} sessionId={sessionId} machineId={target.machineId} /> : null;
});

const MachineSessionResourceDemand = React.memo(function MachineSessionResourceDemand(
    { serverId, sessionId, machineId }: Omit<ResourceViewportSession, 'rowKey'> & Readonly<{ machineId: string }>,
) {
    useMachineSessionSummaryDemand({ serverId, sessionId, machineId });
    return null;
});

type SessionsLibraryResourceProps = Readonly<{
    rowKey: string; serverId: string; sessionId: string; metric: SessionsLibraryResourceMetric; readings: SortReadings;
}>;

/** One fitted Session cell reads the same summary as About. Held values stay in About. */
export const SessionsLibraryResource = React.memo(function SessionsLibraryResource(props: SessionsLibraryResourceProps) {
    const target = useSessionMachineControlTargetState(props.sessionId, props.serverId);
    if (target.status === 'ready') return <MachineSessionResource {...props} machineId={target.machineId} />;
    return <CollectionCellText tabular testID={`sessions-library:${props.metric}`}
        accessibilityLabel={target.status === 'unavailable' ? t('session.rightPanel.resources.notApplicable') : undefined}>—</CollectionCellText>;
});

const MachineSessionResource = React.memo(function MachineSessionResource(
    { rowKey, serverId, sessionId, metric, readings, machineId }: SessionsLibraryResourceProps & Readonly<{ machineId: string }>,
) {
    const resources = useMachineSessionSummary({ serverId, sessionId, machineId }, {
        demand: false, sameLiveTotal: compareSessionResourceMetric[metric],
    });
    const { binding, availability, machineIsKnown, summaryKey } = resources;
    const presentation = availability.kind !== 'live' && resources.reading?.state === 'live'
        ? { ...resources, reading: undefined } : resources;
    const figures = readSessionResourceFigures(presentation, resources.machineName ?? t('common.unknown'));
    const figure = figures[metric];
    const value = readSessionSummaryMetric(availability, metric);
    React.useLayoutEffect(() => {
        if (!binding || value === null) return;
        const delivered = readings.delivered;
        delivered.set(rowKey, { ...delivered.get(rowKey), [metric]: {
            rowKey, serverId, sessionId, metric, machineId, binding, machineIsKnown, summaryKey, value,
        } });
        return () => {
            const { [metric]: _left, ...rest } = delivered.get(rowKey) ?? {};
            if (Object.keys(rest).length > 0) delivered.set(rowKey, rest);
            else delivered.delete(rowKey);
        };
    }, [binding, machineId, machineIsKnown, metric, readings, rowKey, serverId, sessionId, summaryKey, value]);
    const text = value === null ? '—' : [figure.text, figure.qualifier].filter(Boolean).join(' · ');
    const reason = value === null ? (metric === 'cpu' ? figures.cpu.unavailableReason : undefined) ?? figures.reason : undefined;
    return <CollectionCellText tabular testID={`sessions-library:${metric}`}
        accessibilityLabel={[text, reason].filter(Boolean).join(', ')}>{text}</CollectionCellText>;
});
