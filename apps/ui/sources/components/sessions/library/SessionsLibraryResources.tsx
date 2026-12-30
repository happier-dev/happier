import * as React from 'react';
import { Platform } from 'react-native';
import { CollectionCellText } from '@happier-dev/plugin-ui';

import { readSessionResourceFigures } from '@/components/sessions/info/SessionAboutResources';
import { useSessionMachineControlTargetState } from '@/components/sessions/model/useSessionMachineTarget';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { readSessionSummaryMetric, type SessionSummaryLiveTotal } from '@/sync/domains/machines/processes/machineProcessesStore';
import { useMachineSessionSummary, useMachineSessionSummaryDemand } from '@/sync/domains/machines/processes/useMachineProcesses';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { normalizeCredentialScopeServerId, ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionListRowSelector } from '@/sync/store/hooks';
import { t } from '@/text';

export type SessionsLibraryResourceMetric = 'cpu' | 'memory';

type SortReading = Readonly<{ serverId: string; binding: ServerAccountScopeLifetime; value: number }>;
type SortReadings = Map<string, Partial<Record<SessionsLibraryResourceMetric, SortReading>>>;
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

type ChosenSort = Readonly<{ key: 'updated'; direction: SessionsLibraryResourceSort['direction'] }>
    | (Omit<SessionsLibraryResourceSort, 'snapshot'> & Readonly<{ snapshot: ReadonlyMap<string, SortReading> }>);
const DEFAULT_SORT = { key: 'updated', direction: 'descending' } as const;

function accountMatches(reading: SortReading, accounts: ReadonlyMap<string, string> | undefined) {
    return !accounts || accounts.get(reading.serverId) === reading.binding.scope.accountId;
}

function retainEligibleSortReadings(chosen: ChosenSort, accounts: ReadonlyMap<string, string> | undefined) {
    if (chosen.key === 'updated' || !chosen.snapshot.size) return chosen;
    let snapshot: Map<string, SortReading> | undefined;
    for (const [rowKey, reading] of chosen.snapshot) {
        if (accountMatches(reading, accounts)) continue;
        snapshot ??= new Map(chosen.snapshot);
        snapshot.delete(rowKey);
    }
    return snapshot ? { ...chosen, snapshot } : chosen;
}

/** Sort only on user intent. The order stays until the next sort; an Account that changes or signs out takes its readings along. */
export function useSessionsLibraryResourceSort<Row extends Readonly<{ key: string; item: Readonly<{ type: string }> }>>(
    accounts: ReadonlyMap<string, string> | undefined,
    byUpdated: (left: Row, right: Row, direction?: SessionsLibraryResourceSort['direction']) => number,
    /** A phone draws no columns (lab r3b `t-sorthelp`, 390): it keeps the choice and shows the newest first. */
    columns = true,
) {
    const [chosen, setChosen] = React.useState<ChosenSort>(DEFAULT_SORT);
    const current = React.useMemo(() => retainEligibleSortReadings(chosen, accounts), [accounts, chosen]);
    React.useLayoutEffect(() => {
        if (chosen !== current) {
            setChosen(previous => previous === chosen ? current : retainEligibleSortReadings(previous, accounts));
        }
    }, [accounts, chosen, current]);

    const shown = columns || current.key === 'updated' ? current : DEFAULT_SORT;
    const [readings] = React.useState<SortReadings>(() => new Map());
    const order = React.useMemo(() => shown.key === 'updated'
        ? (left: Row, right: Row) => byUpdated(left, right, shown.direction)
        : compareSessionsLibraryResource(shown, byUpdated), [byUpdated, shown]);
    const sort = React.useMemo(() => ({
        key: shown.key, direction: shown.direction,
        onChange: (key: string) => {
            const direction = shown.key === key && shown.direction === 'descending' ? 'ascending' : 'descending';
            if (key === 'updated') {
                setChosen({ key, direction });
                return;
            }
            if (key !== 'cpu' && key !== 'memory') return;
            const snapshot = new Map<string, SortReading>();
            for (const [rowKey, values] of readings) {
                const value = values[key];
                if (value?.binding.isCurrent() && accountMatches(value, accounts)) snapshot.set(rowKey, value);
            }
            setChosen({ key, direction, snapshot });
        },
    }), [accounts, readings, shown]);
    return { readings, order, sort };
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
    const reason = target.status === 'unavailable' ? t('session.rightPanel.resources.notApplicable') : undefined;
    return <ResourceCell metric={props.metric} text="—" reason={reason} accessibilityLabel={reason} />;
});

const MachineSessionResource = React.memo(function MachineSessionResource(
    { rowKey, serverId, sessionId, metric, readings, machineId }: SessionsLibraryResourceProps & Readonly<{ machineId: string }>,
) {
    const resources = useMachineSessionSummary({ serverId, sessionId, machineId }, {
        demand: false, sameLiveTotal: compareSessionResourceMetric[metric],
    });
    const sessionActive = useSessionListRowSelector(serverId, sessionId, row => row?.active);
    const { binding, availability } = resources;
    const presentation = availability.kind !== 'live' && resources.reading?.state === 'live'
        ? { ...resources, reading: undefined } : resources;
    const figures = readSessionResourceFigures(presentation, resources.machineName ?? t('common.unknown'), sessionActive);
    const figure = figures[metric];
    const value = readSessionSummaryMetric(availability, metric);
    React.useLayoutEffect(() => {
        if (!binding || value === null) return;
        readings.set(rowKey, { ...readings.get(rowKey), [metric]: { serverId, binding, value } });
        return () => {
            const { [metric]: _left, ...rest } = readings.get(rowKey) ?? {};
            if (Object.keys(rest).length > 0) readings.set(rowKey, rest);
            else readings.delete(rowKey);
        };
    }, [binding, metric, readings, rowKey, serverId, value]);
    const text = value === null ? '—' : [figure.text, figure.qualifier].filter(Boolean).join(' · ');
    const reason = value === null ? (metric === 'cpu' ? figures.cpu.unavailableReason : undefined) ?? figures.reason : undefined;
    return <ResourceCell metric={metric} text={text} reason={reason} accessibilityLabel={reason ? `${text}, ${reason}` : text} />;
});

function ResourceCell({ metric, text, reason, accessibilityLabel }: Readonly<{
    metric: SessionsLibraryResourceMetric;
    text: string;
    reason?: string;
    accessibilityLabel?: string;
}>) {
    const testID = `sessions-library:${metric}`;
    // On a native tablet the help host would take the tap that opens the Session.
    const help = Platform.OS === 'web' ? reason : undefined;
    const cell = <CollectionCellText tabular testID={testID} accessibilityLabel={help ? undefined : accessibilityLabel}>{text}</CollectionCellText>;
    if (!help) return cell;
    return <Tooltip label={help} accessibilityLabel={accessibilityLabel} testID={`${testID}-help`}>{cell}</Tooltip>;
}
