import { LocalHistorySourceV1Schema, type LocalHistorySessionRowV1, type LocalHistorySourceV1, type LocalHistoryStatusResultV1 } from '@happier-dev/protocol/storage/localHistoryV1';

import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import type { MachineStorageFailure } from '@/sync/domains/machines/storage/machineRpc';
import { resolveAgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { t } from '@/text';
import { formatStorageDay } from './storageCategoryText';
import { describeStorageFailure, formatStorageSize } from './storageViewModel';

export type LocalHistorySourceStatus = LocalHistoryStatusResultV1['sources'][number];

export function localHistorySourceKey(source: LocalHistorySourceStatus['source']): string {
    return JSON.stringify([source.agentId, source.sourceKey]);
}

/** The source a link names, or null when it names none. */
export function readLocalHistorySourceKey(key: string | undefined): LocalHistorySourceV1 | null {
    try {
        const [agentId, sourceKey] = JSON.parse(key ?? 'null') as [unknown, unknown];
        const parsed = LocalHistorySourceV1Schema.safeParse({ agentId, sourceKey });
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** What the Agents keep here together, or null while nothing is sized; "≥" where a store gives no size. */
export function formatAgentSessionsTotal(sources: readonly LocalHistorySourceStatus[] | undefined): string | null {
    const total = sources?.reduce((sum, row) => sum + (row.sizeBytes ?? 0), 0) ?? 0;
    return total > 0 ? formatStorageSize(total, sources!.some(row => row.sizeBytes === null)) : null;
}

/** The sources worth a row: those with sessions or a period to set. Two stores of one Agent carry their own names. */
export function presentLocalHistorySources(sources: readonly LocalHistorySourceStatus[]): readonly LocalHistorySourceStatus[] {
    const shown = sources.filter(row => row.count !== 0 || row.olderThanDays !== null || row.retention || row.unavailableCode);
    const kindOf = (row: LocalHistorySourceStatus) => row.source.sourceKey.split(':', 1)[0];
    return shown.map(row => {
        const siblings = shown.filter(other => other.source.agentId === row.source.agentId);
        if (siblings.length < 2 || siblings.filter(other => kindOf(other) === kindOf(row)).length > 1) return row;
        const { agentId } = row.source;
        const label = resolveAgentUiBehavior(agentId).externalSessions?.browse?.getSourceOptions?.({ agentId, profile: null, labelsByKey: {} })
            .find(option => option.source.kind === kindOf(row))?.label;
        return label ? { ...row, label } : row;
    });
}

export function formatLocalHistoryDays(days: number): string {
    return t('machineStorage.localHistory.days', { days });
}

export function describeNeverRetention(label: string, days: number): string {
    const period = days % 365 === 0 ? t('machineStorage.localHistory.years', { years: days / 365 }) : formatLocalHistoryDays(days);
    return t('machineStorage.localHistory.neverDescription', { label, period });
}

export function readNeverRetentionChoice(retention: LocalHistorySourceStatus['retention']) {
    const choice = readRetentionChoices(retention);
    if (!choice || choice.never || choice.neverDays === null) return null;
    return { currentDays: choice.currentDays, neverDays: choice.neverDays };
}

/** The row's period choices: the Agent's presets and, where it has one, Never. Null while the period is not ours to change. */
export function readRetentionChoices(retention: LocalHistorySourceStatus['retention']) {
    if (!retention?.writable) return null;
    const currentDays = retention.currentDays ?? retention.defaultDays;
    return {
        currentDays, never: retention.never, expectedCurrentDays: retention.currentDays,
        selectedId: retention.never ? 'never' : String(currentDays), presets: retention.presets, neverDays: retention.neverDays,
    };
}

export function formatLocalHistoryCount(count: number): string {
    return t('machineStorage.localHistory.count', { count });
}

export function localHistoryFailureMessage(failure: MachineStorageFailure): string {
    if (failure.reason === 'approval_requested') return t('machineStorage.localHistory.approvalRequested');
    if (failure.errorCode === 'local_history_policy_changed' || failure.errorCode === 'local_history_cleanup_changed') {
        return t('machineStorage.localHistory.changed');
    }
    if (failure.errorCode === 'local_history_annotations_incomplete') return t('machineStorage.localHistory.cleanupPreviewIncomplete');
    if (failure.reason === 'older_happier') return t('machineStorage.localHistory.updateRequired');
    return describeStorageFailure(failure, { closedCopyOnly: true }).reason ?? t('machineStorage.tryAgain');
}

/** How long the Agent keeps its logs, in one sentence; `strong` is the period the sentence is about (lab `lhTable`). */
export function describeAgentRetention(row: LocalHistorySourceStatus): Readonly<{ text: string; strong?: string }> {
    const retention = row.retention;
    if (row.unavailableCode || !retention || retention.blockedReason || retention.never) return { text: describeRetentionState(row) };
    const strong = formatLocalHistoryDays(retention.currentDays ?? retention.defaultDays);
    const period = t('machineStorage.localHistory.retentionDays', { days: strong });
    return { strong, text: retention.currentDays === null ? `${period} ${t('machineStorage.localHistory.retentionDefault')}` : period };
}

function describeRetentionState(row: LocalHistorySourceStatus): string {
    if (row.unavailableCode) return t('machineStorage.localHistory.sourceUnavailable');
    const retention = row.retention;
    if (retention) {
        if (retention.blockedReason === 'managed') return t('machineStorage.localHistory.managed');
        if (retention.blockedReason === 'unreadable') return t('machineStorage.localHistory.unreadable');
        if (retention.never && retention.neverDays !== null) {
            return describeNeverRetention(row.label, retention.neverDays);
        }
        return t('machineStorage.localHistory.retentionDays', { days: formatLocalHistoryDays(retention.currentDays ?? retention.defaultDays) });
    }
    if (row.storage === 'database') return t('machineStorage.localHistory.cleanupDatabase');
    if (row.olderThanDays === null) {
        return t(row.cleanup?.allowed ? 'machineStorage.localHistory.cleanupAvailable' : 'machineStorage.localHistory.cleanupOff');
    }
    return t('machineStorage.localHistory.cleanupOn');
}

/** Whether Happier's own cleanup is the one that ends this Agent's logs: it has no period of its own. */
function happierCleansUp(source: LocalHistorySourceStatus | undefined): boolean {
    return source !== undefined && !source.retention && source.olderThanDays !== null;
}

/** When a log leaves, or null while it stays. Happier's cleanup passes over a log it holds back; an Agent's own does not. */
export function readLocalHistoryLeavesAt(row: LocalHistorySessionRowV1, source: LocalHistorySourceStatus | undefined): number | null {
    const held = row.item?.verdict === 'forbidden' && row.item.reason.code !== 'in_use';
    return held && happierCleansUp(source) ? null : row.leavesAtMs;
}

/** "Leaves 9 Dec", or who takes it next once that day has come. */
export function describeLocalHistoryLeaving(row: LocalHistorySessionRowV1, leavesAtMs: number, source: LocalHistorySourceStatus | undefined): string {
    if (row.kept || leavesAtMs > Date.now()) return t('machineStorage.localHistory.leavesOn', { date: formatStorageDay(leavesAtMs) });
    return t(happierCleansUp(source) ? 'machineStorage.localHistory.leavesNextStart' : 'machineStorage.localHistory.leavesNextCleanup');
}

/** Kept with no date to come back on: it stays until the person lets it go. */
export function isLocalHistoryKeptOpenEnded(row: LocalHistorySessionRowV1): boolean {
    return row.kept && row.leavesAtMs === null;
}

export function isLocalHistoryInUse(row: LocalHistorySessionRowV1): boolean {
    return row.item?.verdict === 'forbidden' && row.item.reason.code === 'in_use';
}

/** What a person can do with one log here: `item` goes on the pile, `canKeep` is for Keep or let go, `keepOnly` is ticked for that alone. */
export function readLocalHistoryRowChoices(row: LocalHistorySessionRowV1, source: LocalHistorySourceStatus | undefined, canTick: boolean) {
    const removable = source?.bulkRemove?.allowed === true;
    const canKeep = isLocalHistoryKeptOpenEnded(row)
        || (source?.canKeep === true && readLocalHistoryLeavesAt(row, source) !== null);
    const item = removable && row.item?.collectable ? row.item : null;
    return { item, removable, canKeep, keepOnly: canTick && canKeep && !item && !isLocalHistoryInUse(row) };
}

/** How long one Keep lasts: the Agent's own period again, or null where the log then stays until it is let go. */
export function readLocalHistoryKeepDays(row: LocalHistorySessionRowV1, source: LocalHistorySourceStatus | undefined): number | null {
    if (isLocalHistoryKeptOpenEnded(row) || !source?.retention) return null;
    return source.retention.currentDays ?? source.retention.defaultDays;
}

/**
 * The ticked Sessions' Keep (lab `lhTable` bulk bar): for how long, where that is one period for all of them, and which
 * of them it reaches when it can't reach every one.
 */
export function describeLocalHistoryBulkKeep(ticked: readonly Readonly<{ row: LocalHistorySessionRowV1; source: LocalHistorySourceStatus | undefined; canKeep: boolean }>[]) {
    const keepable = ticked.filter(entry => entry.canKeep);
    if (keepable.length === 0) return null;
    const periods = new Set(keepable.map(({ row, source }) => readLocalHistoryKeepDays(row, source)));
    const [count] = periods;
    const dateless = new Set(ticked.flatMap(({ canKeep, source }) => !canKeep && source?.canKeep === false ? [source.label] : []));
    return {
        rows: keepable.map(entry => entry.row),
        label: keepable.every(entry => isLocalHistoryKeptOpenEnded(entry.row)) ? t('keepOrLetGo.letGo')
            : periods.size === 1 && count != null ? t('machineStorage.localHistory.keepMore', { count, days: formatLocalHistoryDays(count) })
                : t('machineStorage.localHistory.keep'),
        note: keepable.length === ticked.length ? undefined : [t('machineStorage.localHistory.canKeepDates', { count: keepable.length }),
            ...[...dateless].map(label => t('machineStorage.localHistory.noKeepDate', { label }))].join(' '),
    };
}

/** The one Agent, by name and period, whose own cleanup takes all of these kept logs; null where they differ or it isn't known. */
export function readLocalHistoryReviewAgent(rows: readonly LocalHistorySessionRowV1[], sources: ReadonlyMap<string, LocalHistorySourceStatus>) {
    const agents = rows.map(row => {
        const source = sources.get(localHistorySourceKey(row.source));
        return { label: source?.label, days: readLocalHistoryKeepDays(row, source) };
    });
    const [first] = agents;
    if (!first?.label || first.days === null || agents.some(agent => agent.label !== first.label || agent.days !== first.days)) return null;
    return { label: first.label, keepDays: first.days, days: formatLocalHistoryDays(first.days) };
}

/** What Let go leads to for a log kept without a date, or null where no cleanup would take it. */
export function describeOpenEndedLetGo(row: LocalHistorySessionRowV1, source: LocalHistorySourceStatus | undefined): string | null {
    if (!isLocalHistoryKeptOpenEnded(row) || !source || source.retention || source.olderThanDays === null) return null;
    return t('machineStorage.localHistory.letGoToTrash', { days: formatLocalHistoryDays(source.olderThanDays) });
}

/** The Keep card's facts (lab `lhKeep`): how big, how many subagents, whether it is linked; then, at the end, when it leaves. */
export function describeLocalHistoryCard(row: LocalHistorySessionRowV1, source: LocalHistorySourceStatus | undefined) {
    const facts = [
        row.sizeBytes === null ? null : formatMachineBytes(row.sizeBytes, 'storage'),
        row.subagentTranscripts ? t('machineStorage.localHistory.subagents', { count: row.subagentTranscripts }) : null,
        row.linkedSessionId ? t('machineStorage.localHistory.linked') : null,
    ].filter((fact): fact is string => fact !== null);
    const leaving = row.leavesAtMs === null ? null : describeLocalHistoryLeaving(row, row.leavesAtMs, source);
    const letGo = describeOpenEndedLetGo(row, source);
    return { facts, factAtEnd: leaving, meta: letGo, rowMeta: [...facts, leaving ?? letGo].filter(Boolean).join(' · ') };
}

/** What the "All set" of a due review says (lab `lhKeep`): until when the kept logs stay, and when the others leave. */
export function describeLocalHistoryReviewResult(kept: number, keepDays: number, letGoLeavesAt: readonly number[]): string {
    const keptUntil = formatStorageDay(Date.now() + keepDays * 86_400_000);
    const letGoLast = letGoLeavesAt.length ? formatStorageDay(Math.max(...letGoLeavesAt)) : null;
    return [
        [kept ? t('machineStorage.localHistory.reviewKept', { count: kept, date: keptUntil, last: letGoLast === null }) : null,
            letGoLast !== null ? t('machineStorage.localHistory.reviewLetGo', { count: letGoLeavesAt.length, date: letGoLast,
                sameDay: formatStorageDay(Math.min(...letGoLeavesAt)) === letGoLast }) : null].filter(Boolean).join(' · '),
        kept ? t('machineStorage.localHistory.reviewAgain', { date: keptUntil }) : null,
    ].filter(Boolean).join('\n');
}

/**
 * When a Session's log leaves this machine or, where Happier could move it to Trash, why it stays. On a phone the words
 * stand alone and the link says that a linked one stays; in the table the "Leaves" column names a bare date.
 */
export function describeLocalHistoryStay(row: LocalHistorySessionRowV1, source: LocalHistorySourceStatus | undefined,
    removable: boolean, phone: boolean): string | null {
    const held = row.item?.verdict === 'forbidden' ? row.item.reason.code : null;
    if (held === 'in_use') return t('machineStorage.localHistory.inUse');
    const leavesAtMs = readLocalHistoryLeavesAt(row, source);
    if (leavesAtMs !== null) {
        const date = formatStorageDay(leavesAtMs);
        if (row.kept) return t('machineStorage.localHistory.keptUntil', { date });
        return phone || leavesAtMs <= Date.now() ? describeLocalHistoryLeaving(row, leavesAtMs, source) : date;
    }
    if (row.kept || (removable && held === 'always_kept')) return t('machineStorage.localHistory.staysKept');
    if (removable && held === 'facts_unavailable') {
        if (row.linkedSessionId) return phone ? null : t('machineStorage.localHistory.staysLinked');
        return t('machineStorage.localHistory.staysUnchecked');
    }
    return t('machineStorage.localHistory.stays');
}

/** The overview row's evidence (lab `lhStorage`): how many, then how long the Agent keeps them. */
export function describeAgentSessionFacts(row: LocalHistorySourceStatus): string {
    if (row.unavailableCode) return t('machineStorage.localHistory.sourceUnavailable');
    const days = readAgentRemovalDays(row);
    return [
        row.count === null ? null : formatLocalHistoryCount(row.count),
        days !== null ? t('machineStorage.localHistory.removesAfter', { days: formatLocalHistoryDays(days) })
            : row.olderThanDays === null && !row.retention?.blockedReason ? t('machineStorage.localHistory.keepsUntilRemoved') : null,
    ].filter(Boolean).join(' · ');
}

/** Whether nothing removes this Agent's logs: neither its own period nor Happier's cleanup. */
export function agentSessionsStay(row: LocalHistorySourceStatus): boolean {
    return !row.unavailableCode && !row.retention?.blockedReason && row.olderThanDays === null && readAgentRemovalDays(row) === null;
}

function readAgentRemovalDays(row: LocalHistorySourceStatus): number | null {
    const retention = row.retention;
    if (!retention || retention.never || retention.blockedReason) return null;
    return retention.currentDays ?? retention.defaultDays;
}

export function describeAgentSessionFootprint(row: LocalHistorySourceStatus): string {
    return [
        row.count === null ? null : formatLocalHistoryCount(row.count),
        row.sizeBytes !== null ? formatMachineBytes(row.sizeBytes, 'storage')
            : row.storage === 'database' && row.count !== null ? t('machineStorage.localHistory.inDatabase') : null,
    ].filter(Boolean).join(' · ');
}
