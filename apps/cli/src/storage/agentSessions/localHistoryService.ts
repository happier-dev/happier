import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
    LOCAL_HISTORY_NOTICE_DAYS,
    type AgentLocalHistoryRetentionV1,
    type LocalHistoryItemV1, type LocalHistoryItemsInputV1,
    type LocalHistoryRetentionSetInputV1, type LocalHistorySessionRowV1,
    type LocalHistorySessionsListInputV1, type LocalHistorySessionsListResultV1,
    type LocalHistorySourceV1, type LocalHistoryStatusInputV1, type LocalHistoryStatusResultV1,
} from '@happier-dev/protocol/storage/localHistoryV1';
import type { StorageItemRefV1, StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents';

import { configuration } from '@/configuration';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';
import { ExternalSessionProviderFailureError } from '@/session/external/providerOps';
import { logger } from '@/ui/logger';
import {
    candidateLocator, createAgentSessionsInventory, localHistorySourceKey,
    type AgentSessionInventoryItem, type LocalHistorySource,
} from './inventory';
import { createKeptSessionsStore, keptSessionKey, readKeptSessionActivity, type KeptSession } from './keptSessions';

const dayMs = 86_400_000;
const noticeMs = LOCAL_HISTORY_NOTICE_DAYS * dayMs;
const pageSize = EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxItems;
type Unrouted<T> = Omit<T, 'machineId' | 'serverId'>;
type CleanupPolicy = Readonly<Record<string, Readonly<{ olderThanDays: number }> | undefined>>;
type ProjectItems = (rows: readonly AgentSessionInventoryItem[]) => Promise<readonly (Readonly<{
    item: StorageItemV1;
    ref: StorageItemRefV1;
}> | null)[]>;
type Period = Readonly<{ days: number; native: boolean }>;
type Periods = ReadonlyMap<string, Period>;

const sameSource = (a: LocalHistorySourceV1, b: LocalHistorySourceV1) =>
    localHistorySourceKey(a) === localHistorySourceKey(b);

function leavesAt(
    periods: Periods,
    source: LocalHistorySourceV1,
    activityMs: number,
    kept?: KeptSession,
): number | null {
    const period = periods.get(localHistorySourceKey(source));
    if (!period) return null;
    const anchor = period.native ? kept?.touchedMtimeMs ?? activityMs : Math.max(activityMs, kept?.keptMs ?? activityMs);
    return Math.floor(anchor + period.days * dayMs);
}

function earliestNotice(records: readonly KeptSession[], periods: Periods): number | null {
    let earliest: number | null = null;
    for (const record of records) {
        const date = leavesAt(periods, record, record.activityMs, record);
        if (date === null) continue;
        const notice = Math.max(0, date - noticeMs);
        earliest = earliest === null ? notice : Math.min(earliest, notice);
    }
    return earliest;
}

function nativeFailure(code: 'invalid_request' | 'unsupported' | 'not_found', message: string): never {
    throw new ExternalSessionProviderFailureError({ code, operation: 'localHistory', message, retryable: false });
}

function uniqueItems(items: readonly LocalHistoryItemV1[]): LocalHistoryItemV1[] {
    return [...new Map(items.map(item => [keptSessionKey({ ...item.source, remoteSessionId: item.remoteSessionId }), item])).values()];
}

export function createLocalHistoryService(deps: Readonly<{
    machineId: string;
    activeServerDir: string;
    serverId?: string;
    keptSessionsFile?: string;
    initialKeptDueAtMs?: number | null;
    publishKeptDueAtMs(value: number | null): void | Promise<void>;
    readCleanupPolicy(): Promise<CleanupPolicy>;
    projectItems?: ProjectItems;
    readCredentials?: () => Promise<StoredCredentials | null>;
    discover?: (agentIds?: readonly string[], signal?: AbortSignal) => Promise<readonly LocalHistorySource[]>;
    now?: () => number;
}>) {
    const now = deps.now ?? Date.now;
    const machineKey = createHash('sha256').update(deps.machineId).digest('hex');
    const kept = createKeptSessionsStore({
        filename: deps.keptSessionsFile ?? join(deps.activeServerDir, 'storage', 'agentSessions', machineKey, 'agent-sessions-kept.json'),
        initialDueAtMs: deps.initialKeptDueAtMs,
        publishDueAtMs: deps.publishKeptDueAtMs,
        onPublicationFailure: () => logger.debug('[localHistory] kept-session notice publication unavailable'),
    });
    const discover = deps.discover ?? (async (agentIds, signal) => {
        const { discoverLocalHistorySources } = await import('./discoverSources');
        return discoverLocalHistorySources({
            machineId: deps.machineId, serverId: deps.serverId ?? configuration.activeServerId,
            readCredentials: deps.readCredentials ?? readStoredCredentials, agentIds, signal,
        });
    });

    async function readRetentionRows(
        sources: readonly LocalHistorySource[],
        signal?: AbortSignal,
        committed?: Readonly<{ source: LocalHistorySourceV1; currentDays: number | null; never: boolean }>,
    ) {
        const cleanupPolicy = sources.some(source => source.storage === 'files' && !source.retention)
            ? await deps.readCleanupPolicy()
            : {};
        return Promise.all(sources.map(async source => {
            const committedHere = committed && sameSource(source.key, committed.source) ? committed : undefined;
            const retention = committedHere ?? await source.retention?.read(signal) ?? null;
            const olderThanDays = source.storage === 'files' && !source.retention
                ? cleanupPolicy[normalizeBundledAgentRoutingId(source.key.agentId)]?.olderThanDays ?? null : null;
            return { source, retention, olderThanDays };
        }));
    }

    function periodsFromRows(rows: readonly Readonly<{
        source: LocalHistorySource;
        retention: Readonly<{ currentDays: number | null; never: boolean }> | null;
        olderThanDays: number | null;
    }>[]): Periods {
        const periods = new Map<string, Period>();
        for (const { source, retention, olderThanDays } of rows) {
            const days = retention ? retention.never ? null : retention.currentDays : olderThanDays;
            if (days !== null) periods.set(localHistorySourceKey(source.key), { days, native: Boolean(retention) });
        }
        return periods;
    }

    async function periodsForRecords(
        records: readonly KeptSession[],
        sources: readonly LocalHistorySource[],
        signal?: AbortSignal,
        committed?: Readonly<{ source: LocalHistorySourceV1; currentDays: number | null; never: boolean }>,
    ): Promise<Periods> {
        const referenced = new Set(records.map(localHistorySourceKey));
        return periodsFromRows(await readRetentionRows(sources.filter(source => referenced.has(localHistorySourceKey(source.key))), signal, committed));
    }

    const inventory = createAgentSessionsInventory({
        discover, readKept: kept.read, now, noticeMs,
        async releaseStaleKeeps(stale, signal) {
            const byKey = new Map(stale.map(record => [keptSessionKey(record), record]));
            await kept.change(async records => {
                const current = records.filter(record => !isDeepStrictEqual(record, byKey.get(keptSessionKey(record))));
                if (current.length === records.length) return { records, dueAtMs: kept.dueAtMs(), value: undefined };
                const sources = current.length ? await discover([...new Set(current.map(record => record.agentId))], signal) : [];
                const periods = await periodsForRecords(current, sources, signal);
                return { records: current, dueAtMs: earliestNotice(current, periods), value: undefined };
            });
        },
        async prepareDates(sources, signal) {
            const periods = periodsFromRows(await readRetentionRows(sources, signal));
            return (source, activity, record) => leavesAt(periods, source.key, activity, record);
        },
    });

    async function projectRows(
        items: readonly AgentSessionInventoryItem[],
        projectItems = deps.projectItems,
    ): Promise<LocalHistorySessionRowV1[]> {
        const projections = await projectItems?.(items);
        return items.map((item, index) => ({
            source: { agentId: item.agentId, sourceKey: item.sourceKey },
            remoteSessionId: item.remoteSessionId,
            title: item.title ?? item.remoteSessionId,
            project: item.project,
            updatedAtMs: item.updatedAtMs,
            sizeBytes: item.sizeBytes,
            subagentTranscripts: item.subagentTranscripts,
            linkedSessionId: item.linkedSessionId,
            leavesAtMs: item.leavesAtMs,
            kept: item.keptAtMs !== null,
            ref: projections?.[index]?.ref ?? null,
            item: projections?.[index]?.item ?? null,
            ...(item.externalSource && { externalSource: item.externalSource }),
        }));
    }

    async function due(_input: unknown = undefined, signal?: AbortSignal): Promise<Readonly<{ rows: LocalHistorySessionRowV1[] }>> {
        const dateNow = now();
        const knownDueAtMs = kept.dueAtMs();
        if (knownDueAtMs !== null && knownDueAtMs > dateNow) return { rows: [] };
        const rows = await kept.change(async records => {
            if (records.length === 0) return { records, dueAtMs: null, value: [] };
            const sources = await discover([...new Set(records.map(record => record.agentId))], signal);
            const periods = await periodsForRecords(records, sources, signal);
            const result: LocalHistorySessionRowV1[] = [];
            const removed = new Set<KeptSession>();
            for (const source of sources) {
                const candidates = records.filter(record => sameSource(record, source.key)
                    && (leavesAt(periods, record, record.activityMs, record) ?? Infinity) <= dateNow + noticeMs);
                for (let offset = 0; offset < candidates.length; offset += pageSize) {
                    const page = candidates.slice(offset, offset + pageSize);
                    const logs = await source.describe(page.map(record => ({
                        remoteSessionId: record.remoteSessionId,
                        ...(record.linkData && { linkData: record.linkData }),
                        ...(record.paths && { paths: record.paths }),
                    })), signal, false);
                    const byId = new Map(logs.map(log => [log.remoteSessionId, log]));
                    for (const record of page) {
                        const log = byId.get(record.remoteSessionId);
                        const activity = log?.exists && log.mtimeMs !== null ? readKeptSessionActivity(record, log.mtimeMs) : null;
                        const date = leavesAt(periods, record, record.activityMs, record);
                        if (activity === null || date === null || date <= dateNow) {
                            removed.add(record);
                            continue;
                        }
                        result.push({
                            source: source.key, remoteSessionId: record.remoteSessionId,
                            title: record.remoteSessionId, project: null, updatedAtMs: Math.floor(activity),
                            sizeBytes: log?.sizeBytes ?? null, subagentTranscripts: null,
                            linkedSessionId: null, leavesAtMs: date, kept: true, ref: null, item: null,
                            ...(source.externalSource && { externalSource: source.externalSource }),
                        });
                    }
                }
            }
            const current = records.filter(record => !removed.has(record));
            return { records: current, dueAtMs: earliestNotice(current, periods), value: result };
        });
        return { rows: rows.sort((a, b) => a.leavesAtMs! - b.leavesAtMs!) };
    }

    async function status(input: Unrouted<LocalHistoryStatusInputV1>, signal?: AbortSignal): Promise<LocalHistoryStatusResultV1> {
        const sources = await discover(undefined, signal);
        const retentionRows = await readRetentionRows(sources, signal);
        const previewTarget = input.retentionPreview;
        const preview = retentionRows.find(row => previewTarget && sameSource(row.source.key, previewTarget.source));
        const current = preview?.retention;
        const proposedDays = previewTarget?.days;
        const shortening = typeof proposedDays === 'number' && current
            && (current.never || (current.currentDays !== null && proposedDays < current.currentDays));
        const snapshot = input.includeTotals
            ? await inventory.readSnapshot(signal, sources)
            : shortening && preview
                ? (await preview.source.listMetadata(signal)).map(candidate => ({ source: preview.source, candidate }))
                : [];
        const totals = new Map<string, { count: number; sizeBytes: number | null }>();
        for (const { source, candidate } of snapshot) {
            const key = localHistorySourceKey(source.key);
            const previous = totals.get(key) ?? { count: 0, sizeBytes: 0 };
            const bytes = candidate.logFacts?.sizeBytes ?? null;
            totals.set(key, { count: previous.count + 1, sizeBytes: previous.sizeBytes === null || bytes === null ? null : previous.sizeBytes + bytes });
        }
        const dueAtMs = kept.dueAtMs();
        const leavingSoonCount = input.includeTotals && dueAtMs !== null && dueAtMs <= now()
            ? (await due(undefined, signal)).rows.length
            : undefined;
        const previewCutoff = shortening ? now() - proposedDays * dayMs : null;
        return {
            sources: retentionRows.map(({ source, retention, olderThanDays }) => {
                const total = totals.get(localHistorySourceKey(source.key));
                return {
                    source: source.key, label: source.label, storage: source.storage,
                    canKeep: Boolean(source.keep) || (!source.retention && olderThanDays !== null),
                    retention: retention && 'presets' in retention
                        ? { ...retention, presets: [...retention.presets] } : null,
                    olderThanDays, count: input.includeTotals ? total?.count ?? 0 : null,
                    sizeBytes: input.includeTotals ? total ? total.sizeBytes : 0 : null,
                };
            }),
            keptDueAtMs: kept.dueAtMs(),
            ...(previewCutoff !== null && previewTarget && {
                retentionPreviewCount: snapshot.filter(({ source, candidate }) =>
                    sameSource(source.key, previewTarget.source) && candidate.updatedAtMs <= previewCutoff).length,
            }),
            ...(leavingSoonCount !== undefined && { leavingSoonCount }),
        };
    }

    async function list(input: Unrouted<LocalHistorySessionsListInputV1>, signal?: AbortSignal): Promise<LocalHistorySessionsListResultV1> {
        const page = await inventory.list(input, signal);
        return { ...page, rows: await projectRows(page.rows) };
    }

    async function resolveSource(source: LocalHistorySourceV1, signal?: AbortSignal) {
        return (await discover([source.agentId], signal)).find(candidate => sameSource(candidate.key, source))
            ?? nativeFailure('not_found', 'Local History source could not be resolved');
    }

    async function readRetention(source: LocalHistorySourceV1, signal?: AbortSignal): Promise<AgentLocalHistoryRetentionV1 | null> {
        const resolved = await resolveSource(source, signal);
        const retention = await resolved.retention?.read(signal);
        return retention ? { ...retention, presets: [...retention.presets] } : null;
    }

    async function writeRetention(input: Unrouted<LocalHistoryRetentionSetInputV1>, signal?: AbortSignal) {
        const source = await resolveSource(input.source, signal);
        if (!source.retention) return nativeFailure('unsupported', 'This provider has no retention control');
        const result = await source.retention.write(input, signal);
        await refreshKeptDueAt(signal, { source: source.key, ...result }).catch(() => {
            logger.debug('[localHistory] kept-session notice refresh unavailable after retention change');
        });
        return result;
    }

    async function refreshKeptDueAt(
        signal?: AbortSignal,
        committed?: Readonly<{ source: LocalHistorySourceV1; currentDays: number | null; never: boolean }>,
    ): Promise<void> {
        await kept.change(async records => {
            const agents = [...new Set(records.map(record => record.agentId))];
            const sources = agents.length > 0 ? await discover(agents, signal) : [];
            const periods = await periodsForRecords(records, sources, signal, committed);
            return { records, dueAtMs: earliestNotice(records, periods), value: undefined };
        });
    }

    async function keep(input: Unrouted<LocalHistoryItemsInputV1>, signal?: AbortSignal) {
        return await kept.change(async records => {
            const items = uniqueItems(input.items);
            const allAgents = [...new Set([...records.map(record => record.agentId), ...items.map(item => item.source.agentId)])];
            const sources = await discover(allAgents, signal);
            const rows = await readRetentionRows(sources, signal);
            const periods = periodsFromRows(rows);
            const changes = new Map(records.map(record => [keptSessionKey(record), record]));
            let changed = 0;
            let failure: unknown;
            for (const item of items) {
                try {
                    signal?.throwIfAborted();
                    const source = sources.find(candidate => sameSource(candidate.key, item.source));
                    if (!source) nativeFailure('not_found', 'Local History source could not be resolved');
                    const period = periods.get(localHistorySourceKey(source.key));
                    if (!period || (period.native && !source.keep)) nativeFailure('unsupported', 'This provider cannot keep the requested session');
                    const key = keptSessionKey({ ...item.source, remoteSessionId: item.remoteSessionId });
                    const previous = changes.get(key);
                    let locator = { remoteSessionId: item.remoteSessionId, ...(previous?.linkData && { linkData: previous.linkData }) };
                    const keptMs = now();
                    if (source.keep) {
                        const result = await source.keep(locator, signal);
                        if (result.linkData) locator = { ...locator, linkData: result.linkData };
                        changes.set(key, {
                            ...source.key, ...locator, keptMs,
                            activityMs: previous ? readKeptSessionActivity(previous, result.activityMs) ?? result.activityMs : result.activityMs,
                            touchedMtimeMs: result.touchedMtimeMs,
                        });
                    } else {
                        // A non-native keep needs the provider's current identity
                        // and activity; the metadata walk opens no transcript.
                        const candidate = (await source.listMetadata(signal)).find(row => row.remoteSessionId === item.remoteSessionId);
                        if (!candidate) nativeFailure('not_found', 'Local History session could not be resolved');
                        const identity = candidateLocator(candidate);
                        const [log] = await source.describe([identity], signal, false);
                        if (!log?.exists) nativeFailure('not_found', 'Local History session could not be resolved');
                        changes.set(key, {
                            ...source.key, ...identity, keptMs,
                            ...(identity.paths && { paths: [...identity.paths] }),
                            activityMs: log.mtimeMs ?? candidate.updatedAtMs, touchedMtimeMs: null,
                        });
                    }
                    changed++;
                } catch (error) {
                    failure = error;
                    break;
                }
            }
            const current = [...changes.values()];
            return { records: current, dueAtMs: earliestNotice(current, periods), value: { changed, failure } };
        }).then(({ changed, failure }) => {
            if (failure) throw failure;
            return { changed };
        });
    }

    async function letGo(input: Unrouted<LocalHistoryItemsInputV1>, signal?: AbortSignal) {
        return await kept.change(async records => {
            const keys = new Set(input.items.map(item => keptSessionKey({ ...item.source, remoteSessionId: item.remoteSessionId })));
            const current = records.filter(record => !keys.has(keptSessionKey(record)));
            const sources = current.length > 0 ? await discover([...new Set(current.map(record => record.agentId))], signal) : [];
            const periods = await periodsForRecords(current, sources, signal);
            return { records: current, dueAtMs: earliestNotice(current, periods), value: { changed: records.length - current.length } };
        });
    }

    async function isCleanupSupported(agentId: string, signal?: AbortSignal): Promise<boolean> {
        return (await discover([agentId], signal)).some(source => source.storage === 'files' && !source.retention);
    }

    return { inventory, status, list, due, readRetention, writeRetention, keep, letGo, isCleanupSupported, refreshKeptDueAt };
}

export type LocalHistoryService = ReturnType<typeof createLocalHistoryService>;
