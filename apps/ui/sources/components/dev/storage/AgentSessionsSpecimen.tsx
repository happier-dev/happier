import * as React from 'react';
import type { LocalHistorySessionRowV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import type { StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';

import { AgentSessionRow, SessionTableHead } from '@/components/machines/storage/StorageAgentSessionsPage';
import { showLocalHistoryKeepSheet } from '@/components/machines/storage/LocalHistoryKeepSheet';
import { isLocalHistoryKeptOpenEnded, readLocalHistoryRowChoices, type LocalHistorySourceStatus } from '@/components/machines/storage/localHistoryPresentation';
import { PileBar } from '@/components/machines/storage/PileBar';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

const MACHINE = { serverId: 'specimen', machineId: 'specimen-machine' } as const;
const DAY = 86_400_000;
const MB = 1_000_000;
const NOOP = () => {};

export const AGENT_SESSIONS_SPECIMEN_STATES = ['agentSessions', 'letGoKept', 'letGoReview', 'letGoRefused'] as const;
export type AgentSessionsSpecimenState = (typeof AGENT_SESSIONS_SPECIMEN_STATES)[number];

const files = { storage: 'files', canKeep: true, count: 100, sizeBytes: 1000 * MB } as const;
const CLAUDE: LocalHistorySourceStatus = { ...files, source: { agentId: 'claude', sourceKey: 'specimen' }, label: 'Claude Code', olderThanDays: null,
    bulkRemove: { allowed: true }, retention: { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30, 60, 90], neverDays: 36_500, writable: true } };
/** An Agent without a period of its own, whose old logs Happier moves to Trash: what is kept here has no date. */
const PI: LocalHistorySourceStatus = { ...files, source: { agentId: 'pi', sourceKey: 'specimen' }, label: 'Pi', olderThanDays: 90, retention: null,
    bulkRemove: { allowed: true }, cleanup: { allowed: true } };
const CODEX: LocalHistorySourceStatus = { ...files, source: { agentId: 'codex', sourceKey: 'specimen' }, label: 'Codex', canKeep: false, olderThanDays: null, retention: null };
const SOURCES = [CLAUDE, PI, CODEX];

type Log = Readonly<{ source: LocalHistorySourceStatus; id: string; title: string; project: string; daysAgo: number; megabytes: number | null;
    subagents: number | null; linked?: true; kept?: true; leavesIn?: number; held?: StorageItemV1['reason']['code'] }>;
/** The lab's table (`local-history` lhTable) with every word its Leaves column can say, and the row it doesn't draw: kept without a date. */
const LOGS: readonly Log[] = [
    { source: CLAUDE, id: '2f8a9d10-c41e', title: 'Live Activities ship plan', project: 'happier', daysAgo: 0, megabytes: 38.1, subagents: 6, linked: true, leavesIn: 30, held: 'in_use' },
    { source: CODEX, id: '019a4c22-7e02', title: 'Bump Expo to SDK 56', project: 'happier-ui', daysAgo: 0, megabytes: 214, subagents: 3, linked: true },
    { source: CLAUDE, id: '91c40e8b-06ab', title: 'Relay reconnect backoff', project: 'happier', daysAgo: 1, megabytes: 12.4, subagents: 2, linked: true, leavesIn: 29 },
    { source: PI, id: '2026-10-21_77c1', title: 'Cloudflare worker cold starts', project: 'edge-proxy', daysAgo: 17, megabytes: 4.9, subagents: null, kept: true, held: 'always_kept' },
    { source: CLAUDE, id: 'c20e51aa-9d17', title: 'Admission on the relay node', project: 'happier', daysAgo: 26, megabytes: 61.2, subagents: 14, linked: true, leavesIn: 4 },
    { source: CLAUDE, id: '74bd2f63-3a90', title: 'Dokploy deploy keeps restarting', project: 'infra', daysAgo: 28, megabytes: 8.7, subagents: 1, kept: true, leavesIn: 26 },
    { source: PI, id: '2026-08-02_41be', title: 'Rewrite the self-hosting guide', project: 'docs-site', daysAgo: 97, megabytes: 0.86, subagents: null, leavesIn: -7 },
    { source: PI, id: '2026-08-30_4f1a', title: 'Website hero, three variants', project: 'website', daysAgo: 69, megabytes: null, subagents: null, linked: true, held: 'facts_unavailable' },
];

function createRow(log: Log, now: number): LocalHistorySessionRowV1 {
    const path = `/Users/sam/logs/${log.id}.jsonl`;
    const bytes = (log.megabytes ?? 0) * MB;
    const forbidden = log.held !== undefined;
    const item: StorageItemV1 = { itemId: log.id, kind: 'category-item', categoryId: 'agentSessions', title: log.title, evidence: [], path,
        size: { allocatedBytes: bytes, freesBytes: bytes, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false },
        verdict: forbidden ? 'forbidden' : 'caution', reason: { code: log.held ?? 'not_rebuildable' }, collectable: !forbidden };
    return { source: log.source.source, remoteSessionId: log.id, title: log.title, project: `/Users/sam/dev/${log.project}`, updatedAtMs: now - log.daysAgo * DAY,
        sizeBytes: log.megabytes === null ? null : bytes, subagentTranscripts: log.subagents, linkedSessionId: log.linked ? `specimen-${log.id}` : null,
        leavesAtMs: log.leavesIn === undefined ? null : now + log.leavesIn * DAY, kept: log.kept === true, ref: { itemId: log.id, path }, item };
}

/** The computer's answers, made up: every change succeeds, or every change is refused. Nothing is read or written. */
function createTarget(refuses: boolean): Parameters<typeof showLocalHistoryKeepSheet>[0]['target'] {
    const change = async () => refuses ? { ok: false, reason: 'request_failed' } as const : { ok: true, value: { changed: 1 } } as const;
    return { key: { ...MACHINE, expectedAccountId: null }, keep: change, letGo: change,
        setNever: async () => refuses ? { ok: false, reason: 'request_failed' } : { ok: true, value: { currentDays: 36_500, never: true } } };
}

function openSheet(rows: readonly LocalHistorySessionRowV1[], refuses = false, dueOnMachine?: string): void {
    showLocalHistoryKeepSheet({ rows, sources: SOURCES, target: createTarget(refuses), beginDueReview: () => NOOP, dueOnMachine });
}

/**
 * A computer's Agent sessions table and its Keep or let go sheet (lab `local-history` lhTable, lhKeep) over made-up logs.
 * `letGoKept` opens the sheet for the log kept without a date, `letGoReview` for three kept ones that leave soon, `letGoRefused` for one
 * whose change the computer refuses. Deciding the last card shows All set.
 */
export function AgentSessionsSpecimen(props: Readonly<{ state: AgentSessionsSpecimenState; now: number }>) {
    const { state, now } = props;
    const compact = useDeviceType() === 'phone';
    const [ticked, setTicked] = React.useState<ReadonlySet<string>>(new Set());
    const rows = React.useMemo(() => LOGS.map(log => {
        const row = createRow(log, now);
        return { source: log.source, row, ...readLocalHistoryRowChoices(row, log.source, true) };
    }), [now]);
    const tickable = rows.filter(entry => entry.item || entry.keepOnly).map(entry => entry.row.remoteSessionId);
    const picked = rows.filter(({ row }) => ticked.has(row.remoteSessionId));
    const keepable = picked.filter(entry => entry.canKeep).map(entry => entry.row);
    const toggle = (id: string) => setTicked(current => new Set(current.has(id) ? [...current].filter(other => other !== id) : [...current, id]));
    React.useEffect(() => {
        if (state === 'agentSessions') return;
        const all = rows.map(({ row }) => row);
        if (state === 'letGoKept') return openSheet(all.filter(isLocalHistoryKeptOpenEnded));
        const due = all.filter(row => row.source.agentId === 'claude' && row.item?.verdict !== 'forbidden').map((row, index) => ({ ...row, kept: true, leavesAtMs: now + (index + 2) * DAY }));
        openSheet(state === 'letGoReview' ? due : due.slice(-1), state === 'letGoRefused', 'leeroy-mbp');
    }, [now, rows, state]);
    return (
        <ItemList testID="agent-sessions-specimen">
            <ItemGroup title={t('machineStorage.localHistory.sessionsTitle')}>
                {compact ? null : <SessionTableHead tick={{ state: picked.length === 0 ? 'group-unchecked' : picked.length < tickable.length ? 'group-mixed' : 'group-checked',
                    onToggle: () => setTicked(new Set(picked.length < tickable.length ? tickable : [])) }} sort="newest" onSort={NOOP} />}
                {rows.map(({ row, source, item, removable, canKeep, keepOnly }, index) => (
                    <AgentSessionRow key={row.remoteSessionId} row={row} source={source} namesAgent={false} removable={removable}
                        collect={item || keepOnly ? { state: ticked.has(row.remoteSessionId) ? 'collected' : 'available', onToggle: () => toggle(row.remoteSessionId) } : null}
                        serverId={MACHINE.serverId} compact={compact} disabled={false} showDivider={index < rows.length - 1}
                        onKeep={canKeep && !item && !keepOnly ? () => openSheet([row]) : undefined} />
                ))}
            </ItemGroup>
            {picked.length === 0 ? null : <PileBar compact={compact} note={t('machineStorage.pile.readyNote')} reviewCount={picked.filter(entry => entry.item).length}
                bar={{ kind: 'ready', count: picked.length, freesBytes: picked.reduce((sum, entry) => sum + (entry.item?.size.freesBytes ?? 0), 0) }}
                onClear={() => setTicked(new Set())} onReview={picked.some(entry => entry.item) ? NOOP : undefined}
                keepAction={keepable.length ? { label: t(keepable.every(isLocalHistoryKeptOpenEnded) ? 'keepOrLetGo.letGo' : 'machineStorage.localHistory.keep'),
                    onPress: () => openSheet(keepable) } : undefined} />}
        </ItemList>
    );
}
