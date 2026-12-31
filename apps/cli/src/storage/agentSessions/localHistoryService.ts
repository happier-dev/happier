import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
    LOCAL_HISTORY_NOTICE_DAYS,
    type LocalHistoryDueListResultV1, type LocalHistoryItemV1, type LocalHistoryItemsInputV1, type LocalHistoryRetentionSetInputV1,
    type LocalHistorySessionRowV1,
    type LocalHistorySessionsListInputV1, type LocalHistorySessionsListResultV1,
    type LocalHistorySourceV1, type LocalHistoryStatusInputV1, type LocalHistoryStatusResultV1,
} from '@happier-dev/protocol/storage/localHistoryV1';
import type { MachineStoragePolicyV1, StorageItemRefV1, StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';

import { configuration } from '@/configuration';
import { timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import { startFileWatcher } from '@/integrations/watcher/startFileWatcher';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';
import { ExternalSessionProviderFailureError, isExternalSessionProviderFailureError } from '@/session/external/providerOps';
import { agentSessionStorageRef } from '../categories/agentSessions';
import { logger } from '@/ui/logger';
import {
    candidateLocator, createAgentSessionsInventory, localHistoryEntryKey, localHistorySourceKey, readLeavesSoon, readLocalHistorySource,
    type AgentSessionInventoryItem, type CandidateLocator, type LocalHistorySource, type RowDeadline,
} from './inventory';
import { agentSessionBulkRemove, agentSessionCleanup, readAgentCleanupDays, readAgentSessionRetentionHold } from './management';
import { createKeptSessionsStore, keptSessionKey, readKeptSessionActivity, type KeptSession } from './keptSessions';

const dayMs = 86_400_000;
const noticeMs = LOCAL_HISTORY_NOTICE_DAYS * dayMs;
const pageSize = EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxItems;
type Unrouted<T> = Omit<T, 'machineId' | 'serverId'>;
type ProjectItems = (rows: readonly AgentSessionInventoryItem[]) => Promise<readonly (Readonly<{
    item: StorageItemV1;
    ref: StorageItemRefV1;
}> | null)[]>;
/** A null period is an explicit Never. An absent source has no current fact. */
type Periods = ReadonlyMap<string, number | null>;
type CleanupPeriods = MachineStoragePolicyV1['agentSessionCleanup'];

function dueAt(activityMs: number, days: number) {
    return Math.floor(activityMs + days * dayMs);
}

function cleanupDays(periods: CleanupPeriods, source: LocalHistorySource): number | null {
    return agentSessionCleanup(source).allowed ? readAgentCleanupDays(periods, source.key.agentId) : null;
}

function readRowDeadline(nativeDays: number | null | undefined, happierDays: number | null): RowDeadline {
    return {
        usesCleanup: happierDays !== null,
        read(activityMs, kept, annotation) {
            const native = nativeDays == null ? null : dueAt(kept?.touchedMtimeMs ?? activityMs, nativeDays);
            const happier = happierDays === null || readAgentSessionRetentionHold(kept !== undefined, annotation) !== null
                ? null : dueAt(activityMs, happierDays);
            if (native === null) return happier;
            return happier === null ? native : Math.min(native, happier);
        },
    };
}

const sameSource = (a: LocalHistorySourceV1, b: LocalHistorySourceV1) =>
    localHistorySourceKey(a) === localHistorySourceKey(b);

function leavesAt(
    periods: Periods,
    source: LocalHistorySourceV1,
    activityMs: number,
    kept?: KeptSession,
): number | null {
    const days = periods.get(localHistorySourceKey(source));
    return readRowDeadline(days, null).read(activityMs, kept, 'unknown');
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
    projectItems?: ProjectItems;
    readCredentials?: () => Promise<StoredCredentials | null>;
    readCleanupPeriods?: () => CleanupPeriods | undefined;
    discover?: (agentIds?: readonly string[], signal?: AbortSignal) => Promise<readonly LocalHistorySource[]>;
    now?: () => number;
}>) {
    const now = deps.now ?? Date.now;
    const readCleanupPeriods = () => deps.readCleanupPeriods?.() ?? {};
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

    async function readRetention(source: LocalHistorySource, signal?: AbortSignal) {
        return await source.retention?.read(signal) ?? null;
    }

    async function readRetentionRows(sources: readonly LocalHistorySource[], signal?: AbortSignal) {
        return Promise.all(sources.map(async source => ({ source, retention: await readRetention(source, signal) })));
    }

    type RetentionRows = Awaited<ReturnType<typeof readRetentionRows>>;
    function projectRetention(retention: RetentionRows[number]['retention']) {
        if (!retention) return null;
        const { watchPaths: _watchPaths, ...facts } = retention;
        return { ...facts, presets: [...facts.presets] };
    }

    function periodsFromRows(rows: RetentionRows): Periods {
        const periods = new Map<string, number | null>();
        for (const { source, retention } of rows) {
            if (retention) {
                if (retention.never) periods.set(localHistorySourceKey(source.key), null);
                else if (retention.currentDays !== null) periods.set(localHistorySourceKey(source.key), retention.currentDays);
            }
        }
        return periods;
    }

    async function retentionForRecords(records: readonly KeptSession[], sources: readonly LocalHistorySource[], signal?: AbortSignal): Promise<RetentionRows> {
        const referenced = new Set(records.map(localHistorySourceKey));
        return readRetentionRows(sources.filter(source => referenced.has(localHistorySourceKey(source.key))), signal);
    }

    const lifetime = new AbortController();
    const watches = new Map<string, ReturnType<typeof startFileWatcher>>();
    const reportWatchUnavailable = () => logger.debug('[localHistory] kept-session retention watch unavailable');

    async function refreshKeptNotices() {
        const signal = lifetime.signal;
        if (signal.aborted) return;
        await kept.change(async records => {
            signal.throwIfAborted();
            const sources = records.length ? await discover([...new Set(records.map(record => record.agentId))], signal) : [];
            const retention = await retentionForRecords(records, sources, signal);
            signal.throwIfAborted();
            return withNotice(records, records, retention, undefined);
        });
    }

    function withNotice<T>(previous: readonly KeptSession[], current: readonly KeptSession[], retentionRows: RetentionRows, value: T,
        periods = periodsFromRows(retentionRows), retainUnobservedWatches = false) {
        if (!lifetime.signal.aborted) {
            const referenced = new Set(current.map(localHistorySourceKey));
            const paths = new Set(retentionRows.flatMap(({ source, retention }) =>
                referenced.has(localHistorySourceKey(source.key)) ? retention?.watchPaths ?? [] : []));
            for (const [path, stop] of watches) {
                if (paths.has(path) || (retainUnobservedWatches && referenced.size > 0)) continue;
                stop();
                watches.delete(path);
            }
            for (const path of paths) {
                if (watches.has(path)) continue;
                try {
                    const stop = startFileWatcher(path, async () => {
                        await refreshKeptNotices().catch(() => {
                            if (!lifetime.signal.aborted) logger.debug('[localHistory] kept-session retention refresh unavailable');
                        });
                    }, { recovery: 'events', onWatcherUnavailable: reportWatchUnavailable });
                    watches.set(path, stop);
                    const forget = () => {
                        if (watches.get(path) === stop) watches.delete(path);
                    };
                    void stop.done.then(forget, forget);
                } catch {
                    reportWatchUnavailable();
                }
            }
        }
        // A legacy aggregate identifies its origin only if there was a single kept record.
        const legacyRecord = previous.length === 1 && previous[0].noticeAtMs === undefined ? previous[0] : undefined;
        let dueAtMs: number | null = null;
        const records = current.map(record => {
            const date = leavesAt(periods, record, record.activityMs, record);
            const noticeAtMs = date !== null ? Math.max(0, date - noticeMs)
                : periods.has(localHistorySourceKey(record)) ? null
                : record === legacyRecord ? kept.dueAtMs() : record.noticeAtMs;
            if (noticeAtMs != null) dueAtMs = dueAtMs === null ? noticeAtMs : Math.min(dueAtMs, noticeAtMs);
            return noticeAtMs === record.noticeAtMs ? record : { ...record, noticeAtMs };
        });
        return { records, dueAtMs, value };
    }

    const inventory = createAgentSessionsInventory({
        discover, readKept: kept.read, now, noticeMs,
        async releaseStaleKeeps(stale, signal) {
            const byKey = new Map(stale.map(record => [keptSessionKey(record), record]));
            await kept.change(async records => {
                const current = records.filter(record => !isDeepStrictEqual(record, byKey.get(keptSessionKey(record))));
                if (current.length === records.length) return { records, dueAtMs: kept.dueAtMs(), value: undefined };
                const sources = current.length ? await discover([...new Set(current.map(record => record.agentId))], signal) : [];
                return withNotice(records, current, await retentionForRecords(current, sources, signal), undefined);
            });
        },
        async prepareDates(source, signal) {
            const periods = periodsFromRows(await readRetentionRows([source], signal));
            return readRowDeadline(periods.get(localHistorySourceKey(source.key)), cleanupDays(readCleanupPeriods(), source));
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

    async function readDue(signal?: AbortSignal) {
        const dateNow = now();
        return kept.change<LocalHistoryDueListResultV1>(async records => {
            if (records.length === 0) return { records, dueAtMs: null, value: { rows: [] } };
            signal?.throwIfAborted();
            const referenced = new Set(records.map(localHistorySourceKey));
            const sources = (await discover([...new Set(records.map(record => record.agentId))], signal))
                .filter(source => referenced.has(localHistorySourceKey(source.key)));
            const observedRetention: RetentionRows = [];
            const outcomes = await Promise.all(sources.map(source => readLocalHistorySource(source, async () => {
                const retention = await readRetention(source, signal);
                observedRetention.push({ source, retention });
                const periods = periodsFromRows([{ source, retention }]);
                const rows: LocalHistorySessionRowV1[] = [];
                const removed: KeptSession[] = [];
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
                            removed.push(record);
                            continue;
                        }
                        rows.push({
                            source: source.key, remoteSessionId: record.remoteSessionId,
                            title: record.remoteSessionId, project: null, updatedAtMs: Math.floor(activity),
                            sizeBytes: log?.sizeBytes ?? null, subagentTranscripts: null,
                            linkedSessionId: null, leavesAtMs: date, kept: true, ref: null, item: null,
                            ...(source.externalSource && { externalSource: source.externalSource }),
                        });
                    }
                }
                return { retention, rows, removed };
            }, signal)));
            signal?.throwIfAborted();
            const complete = outcomes.flatMap(outcome => 'value' in outcome ? [outcome] : []);
            const periods = periodsFromRows(complete.map(({ source, value }) => ({ source, retention: value.retention })));
            const removed = new Set(complete.flatMap(({ value }) => value.removed));
            const current = records.filter(record => !removed.has(record));
            const next = withNotice(records, current, observedRetention, undefined, periods, observedRetention.length < sources.length);
            const incomplete = complete.length !== outcomes.length
                || next.records.some(record => record.noticeAtMs != null && record.noticeAtMs <= dateNow
                    && !periods.has(localHistorySourceKey(record)));
            return { ...next, value: {
                rows: complete.flatMap(({ value }) => value.rows).sort((a, b) => a.leavesAtMs! - b.leavesAtMs!),
                ...(incomplete ? { incomplete: true } : {}),
            } };
        });
    }

    async function status(input: Unrouted<LocalHistoryStatusInputV1>, signal?: AbortSignal,
    ): Promise<LocalHistoryStatusResultV1> {
        const preview = input.retentionPreview;
        const previewOnly = preview && !input.includeTotals ? preview.source : undefined;
        const discovered = await timeWebLatencyPhase('storage.history.sources', () => discover(previewOnly ? [previewOnly.agentId] : undefined, signal));
        const sources = previewOnly ? discovered.filter(source => sameSource(source.key, previewOnly)) : discovered;
        const [retentionRows, snapshot] = await Promise.all([
            timeWebLatencyPhase('storage.history.retention', () =>
                Promise.all(sources.map(source => readLocalHistorySource(source, () => readRetention(source, signal), signal)))),
            input.includeTotals ? inventory.readSnapshot(signal, sources) : [],
        ]);
        // How many logs the Agent would remove at its next cleanup after a shorter period, Kept ones whose touch is
        // older included. A longer period removes none, so it has no count.
        let retentionPreviewCount: number | undefined;
        if (preview && preview.days !== 'never') {
            const row = retentionRows.find(outcome => sameSource(outcome.source.key, preview.source));
            if (!row) nativeFailure('not_found', 'Local History source could not be resolved');
            if ('failure' in row) throw row.failure;
            if (!row.value) nativeFailure('unsupported', 'This provider has no retention control');
            const { never, currentDays } = row.value;
            if (never || (currentDays !== null && preview.days < currentDays)) {
                const cutoff = now() - preview.days * dayMs;
                retentionPreviewCount = (await row.source.listMetadata(signal)).filter(candidate => candidate.updatedAtMs <= cutoff).length;
            }
        }
        const cleanupPeriods = readCleanupPeriods();
        const totals = new Map<string, { count: number; sizeBytes: number | null; leavingSoonCount?: number }>();
        let leavingSoonCount: number | undefined;
        if (input.includeTotals) {
            const periods = periodsFromRows(retentionRows.flatMap(row => 'value' in row ? [{ source: row.source, retention: row.value }] : []));
            const records = new Map((await kept.read()).map(record => [keptSessionKey(record), record]));
            const soonAt = now() + noticeMs;
            const sources = snapshot.flatMap(outcome => {
                if ('failure' in outcome) return [];
                const key = localHistorySourceKey(outcome.source.key);
                const period = periods.get(key);
                const deadline = readRowDeadline(period, cleanupDays(cleanupPeriods, outcome.source));
                return [{ key, period, deadline, entries: outcome.value }];
            });
            const candidates = sources.flatMap(({ deadline, entries }) => deadline.usesCleanup ? entries.filter(entry =>
                readLeavesSoon(entry, records.get(localHistoryEntryKey(entry)), deadline, soonAt, 'clear').soon) : []);
            const annotations = await timeWebLatencyPhase('storage.history.totals-links', () => inventory.annotate(candidates, signal));
            leavingSoonCount = 0;
            for (const { key, period, deadline, entries } of sources) {
                let sourceLeavingSoonCount = 0;
                let sizeBytes: number | null = 0;
                for (const entry of entries) {
                    const bytes = entry.candidate.logFacts?.sizeBytes;
                    sizeBytes = bytes == null || sizeBytes === null ? null : sizeBytes + bytes;
                    const entryKey = localHistoryEntryKey(entry);
                    const annotation = annotations.get(entryKey)?.annotation ?? 'unknown';
                    if (readLeavesSoon(entry, records.get(entryKey), deadline, soonAt, annotation).soon) {
                        sourceLeavingSoonCount++;
                    }
                }
                totals.set(key, {
                    count: entries.length, sizeBytes,
                    ...((period !== undefined || deadline.usesCleanup) && { leavingSoonCount: sourceLeavingSoonCount }),
                });
                leavingSoonCount += sourceLeavingSoonCount;
            }
        }
        return {
            sources: retentionRows.map(outcome => {
                const { source } = outcome;
                const retention = 'value' in outcome ? outcome.value : null;
                const total = totals.get(localHistorySourceKey(source.key));
                const olderThanDays = cleanupDays(cleanupPeriods, source);
                return {
                    source: source.key, label: source.label, storage: source.storage,
                    canKeep: Boolean(source.keep) || olderThanDays !== null,
                    retention: projectRetention(retention),
                    ...('failure' in outcome && { unavailableCode: outcome.failure.code }),
                    ...(input.includeCleanupCapabilities && {
                        bulkRemove: agentSessionBulkRemove(source.key.agentId, source.storage),
                        cleanup: agentSessionCleanup(source),
                    }),
                    olderThanDays, count: total?.count ?? null,
                    sizeBytes: total?.sizeBytes ?? null,
                    ...(total?.leavingSoonCount !== undefined && { leavingSoonCount: total.leavingSoonCount }),
                };
            }),
            keptDueAtMs: kept.dueAtMs(),
            ...(retentionPreviewCount !== undefined && { retentionPreviewCount }),
            ...(leavingSoonCount !== undefined && { leavingSoonCount }),
        };
    }

    async function list(input: Unrouted<LocalHistorySessionsListInputV1>, signal?: AbortSignal): Promise<LocalHistorySessionsListResultV1> {
        const page = await inventory.list(input, signal);
        return { ...page, rows: await timeWebLatencyPhase('storage.history.projection', () => projectRows(page.rows)) };
    }

    async function keepLocally(source: LocalHistorySource, locator: CandidateLocator,
        signal?: AbortSignal) {
        const [log] = await source.describe([locator], signal, false);
        if (!log?.exists || log.mtimeMs === null) nativeFailure('not_found', 'The local session log is unavailable');
        return { activityMs: log.mtimeMs, touchedMtimeMs: null, linkData: locator.linkData };
    }

    async function keep(input: Unrouted<LocalHistoryItemsInputV1>, signal?: AbortSignal) {
        let changed = 0;
        return await kept.change(async records => {
            const items = uniqueItems(input.items);
            const allAgents = [...new Set([...records.map(record => record.agentId), ...items.map(item => item.source.agentId)])];
            const sources = await discover(allAgents, signal);
            const rows = await readRetentionRows(sources, signal);
            const periods = periodsFromRows(rows);
            const changes = new Map(records.map(record => [keptSessionKey(record), record]));
            const locatorsBySource = new Map<LocalHistorySource, ReadonlyMap<string, CandidateLocator>>();
            async function localLocator(source: LocalHistorySource, remoteSessionId: string): Promise<CandidateLocator> {
                let locators = locatorsBySource.get(source);
                if (!locators) {
                    const candidates = await source.listMetadata(signal);
                    locators = new Map(candidates.map(candidate => [candidate.remoteSessionId, candidateLocator(candidate)]));
                    locatorsBySource.set(source, locators);
                }
                return locators.get(remoteSessionId) ?? nativeFailure('not_found', 'The local session log is unavailable');
            }
            let failure: unknown;
            for (const item of items) {
                try {
                    signal?.throwIfAborted();
                    const source = sources.find(candidate => sameSource(candidate.key, item.source));
                    if (!source) nativeFailure('not_found', 'Local History source could not be resolved');
                    const nativeKeep = periods.get(localHistorySourceKey(source.key)) != null && source.keep;
                    if (!nativeKeep && cleanupDays(readCleanupPeriods(), source) === null) {
                        nativeFailure('unsupported', 'This provider cannot keep the requested session');
                    }
                    const key = keptSessionKey({ ...item.source, remoteSessionId: item.remoteSessionId });
                    const previous = changes.get(key);
                    const locator = nativeKeep
                        ? { remoteSessionId: item.remoteSessionId, ...(previous?.linkData && { linkData: previous.linkData }) }
                        : await localLocator(source, item.remoteSessionId);
                    const keptMs = now();
                    const result = nativeKeep ? await nativeKeep(locator, signal) : await keepLocally(source, locator, signal);
                    changed++;
                    const linkData = result.linkData ?? locator.linkData;
                    changes.set(key, {
                        ...source.key, remoteSessionId: item.remoteSessionId,
                        ...(linkData && { linkData }), keptMs,
                        activityMs: previous ? readKeptSessionActivity(previous, result.activityMs) ?? result.activityMs : result.activityMs,
                        touchedMtimeMs: result.touchedMtimeMs,
                    });
                } catch (error) {
                    failure = error;
                    break;
                }
            }
            const current = [...changes.values()];
            return withNotice(records, current, rows, failure, periods);
        }).finally(() => {
            if (changed) inventory.invalidate();
        }).then(failure => {
            if (failure) throw failure;
            return { changed };
        });
    }

    async function letGo(input: Unrouted<LocalHistoryItemsInputV1>, signal?: AbortSignal) {
        return await kept.change(async records => {
            const keys = new Set(input.items.map(item => keptSessionKey({ ...item.source, remoteSessionId: item.remoteSessionId })));
            const current = records.filter(record => !keys.has(keptSessionKey(record)));
            const sources = current.length > 0 ? await discover([...new Set(current.map(record => record.agentId))], signal) : [];
            return withNotice(records, current, await retentionForRecords(current, sources, signal), { changed: records.length - current.length });
        });
    }

    async function setRetention(input: Unrouted<LocalHistoryRetentionSetInputV1>, signal?: AbortSignal) {
        const sources = await discover([input.source.agentId], signal);
        const source = sources.find(candidate => sameSource(candidate.key, input.source));
        if (!source) return nativeFailure('not_found', 'Local History source could not be resolved');
        if (!source.retention?.write) return nativeFailure('unsupported', 'This provider has no retention control');
        const result = await source.retention.write(input, signal).catch((error: unknown) => {
            // The provider refused under its settings lock: the period moved since the person saw it.
            if (isExternalSessionProviderFailureError(error) && error.message === 'local_history_policy_changed') {
                throw Object.assign(new Error('Local History retention changed'), { code: 'local_history_policy_changed' });
            }
            throw error;
        });
        await refreshKeptNotices().catch(() => {
            logger.debug('[localHistory] kept-session notice refresh unavailable after retention change');
        });
        return result;
    }

    async function cleanupSources(agentId: string, signal?: AbortSignal) {
        const sources = await discover([agentId], signal);
        const permitted = sources.filter(source => agentSessionCleanup(source).allowed);
        if (!permitted.length) {
            const capability = sources[0] ? agentSessionCleanup(sources[0]) : agentSessionBulkRemove(agentId, 'files');
            throw Object.assign(new Error('Automatic Agent Session cleanup is unavailable'), {
                code: capability.allowed ? 'local_history_source_unavailable' : capability.reason,
            });
        }
        return permitted;
    }

    async function prepareCleanup(periods: CleanupPeriods, sources: readonly LocalHistorySource[], signal: AbortSignal = lifetime.signal) {
        const at = now();
        function isDue(activityMs: number, days: number | null, atMs: number) {
            return days !== null && dueAt(activityMs, days) <= atMs;
        }
        const outcomes = await inventory.walk(sources, signal);
        const selected = outcomes.flatMap(outcome => {
            if ('failure' in outcome) throw outcome.failure;
            const days = readAgentCleanupDays(periods, outcome.source.key.agentId);
            return outcome.value.filter(({ candidate }) => isDue(candidate.updatedAtMs, days, at));
        });
        const rows = (await inventory.enrich(selected, { hydrate: false, annotate: true, signal }))
            .filter(row => isDue(row.updatedAtMs, readAgentCleanupDays(periods, row.agentId), at));
        const annotationsIncomplete = rows.some(row => row.annotation === 'unknown');
        const byItemId = new Map(rows.flatMap(row => row.paths?.[0] ? [[agentSessionStorageRef(row.paths[0]).itemId, row] as const] : []));
        return { rows, annotationsIncomplete, find: (paths: readonly string[]) => inventory.findWithin(paths, selected, true),
            isStillDue(ref: StorageItemRefV1) {
                const row = byItemId.get(ref.itemId);
                return row !== undefined && isDue(row.updatedAtMs, readAgentCleanupDays(readCleanupPeriods(), row.agentId), now());
            },
        };
    }

    return { inventory, status, list, cleanupSources, prepareCleanup,
        discoverCleanupSources: async (periods: CleanupPeriods) => (await discover(Object.keys(periods), lifetime.signal))
            .filter(source => cleanupDays(periods, source) !== null),
        due: async (_input?: unknown, signal?: AbortSignal) => readDue(signal), keep, letGo, setRetention, refreshKeptNotices,
        dispose() {
            lifetime.abort();
            for (const stop of watches.values()) stop();
            watches.clear();
        },
    };
}

export type LocalHistoryService = ReturnType<typeof createLocalHistoryService>;
