import type { ExternalSessionsSource } from '@happier-dev/protocol';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import type {
    LocalHistorySessionsListInputV1, LocalHistorySessionsListResultV1, LocalHistorySourceV1,
} from '@happier-dev/protocol/storage/localHistoryV1';

import { ExternalSessionProviderFailureError, isExternalSessionProviderFailureError, type ExternalSessionLocalHistoryOperations, type IndexedExternalSessionCandidate } from '@/session/external/providerOps';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';
import { timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import type { StoredCredentials } from '@/persistence';
import { annotateExternalSessionCandidateGroups, type CandidateAnnotationGroup } from '@/session/actions/externalSessions/candidateAnnotations';
import { resolveExternalSessionCandidateIdentityKey } from '@/session/actions/externalSessions/candidateQuery';
import { createStoragePathIndex, storagePathContains } from '../storagePath';
import { readStoragePathIdentity } from '../trash/removeStoragePath';
import { keptSessionKey, readKeptSessionActivity, type KeptSession } from './keptSessions';

export type LogDescription = Awaited<ReturnType<ExternalSessionLocalHistoryOperations['describeLogs']>>['logs'][number];
export type CandidateLocator = Parameters<ExternalSessionLocalHistoryOperations['describeLogs']>[0]['candidates'][number];
export type LocalHistorySource = Readonly<{
    key: LocalHistorySourceV1;
    label: string;
    storage: ExternalSessionLocalHistoryOperations['storage'];
    externalSource?: ExternalSessionsSource;
    resolveRoots?(signal?: AbortSignal): Promise<readonly string[]>;
    findCandidates?(paths: readonly string[], signal?: AbortSignal): Promise<readonly IndexedExternalSessionCandidate[]>;
    listMetadata(signal?: AbortSignal): Promise<readonly IndexedExternalSessionCandidate[]>;
    describe(candidates: readonly CandidateLocator[], signal?: AbortSignal, includeCompanions?: false): Promise<readonly LogDescription[]>;
    hydrate?(candidates: readonly IndexedExternalSessionCandidate[], signal?: AbortSignal): Promise<readonly IndexedExternalSessionCandidate[]>;
    annotation?: Omit<CandidateAnnotationGroup, 'candidates'> & Readonly<{
        credentials: StoredCredentials;
        machineId: string;
    }>;
    retention?: Readonly<{
        read(signal?: AbortSignal): ReturnType<NonNullable<ExternalSessionLocalHistoryOperations['retention']>['read']>;
        write?(input: Readonly<{ days: number | 'never'; expectedCurrentDays?: number | null }>, signal?: AbortSignal):
            ReturnType<NonNullable<ExternalSessionLocalHistoryOperations['retention']>['write']>;
    }>;
    keep?(locator: CandidateLocator, signal?: AbortSignal): ReturnType<NonNullable<ExternalSessionLocalHistoryOperations['keep']>>;
}>;

export type InventoryEntry = Readonly<{ source: LocalHistorySource; candidate: IndexedExternalSessionCandidate }>;
type ReadLeavesAt = (activityMs: number, record: KeptSession | undefined) => number | null;
type SourceFailure = Readonly<{ source: LocalHistorySource; failure: ExternalSessionProviderFailureError }>;
type SourceRead<T> = Readonly<{ source: LocalHistorySource; value: T }> | SourceFailure;
type InventorySnapshot = readonly SourceRead<readonly InventoryEntry[]>[];
type InventoryDetails = Pick<IndexedExternalSessionCandidate, 'title' | 'cwd' | 'updatedAtMs'>;
type UnavailableSource = NonNullable<LocalHistorySessionsListResultV1['unavailableSources']>[number];

export async function readLocalHistorySource<T>(
    source: LocalHistorySource, read: () => Promise<T>, signal?: AbortSignal,
): Promise<SourceRead<T>> {
    try {
        return { source, value: await read() };
    } catch (error) {
        signal?.throwIfAborted();
        if (!isExternalSessionProviderFailureError(error)) throw error;
        return { source, failure: error };
    }
}

export type AgentSessionInventoryItem = Readonly<{
    paths: readonly string[] | null;
    storage?: LocalHistorySource['storage'];
    agentId: string;
    sourceKey: string;
    remoteSessionId: string;
    title: string | null;
    project: string | null;
    updatedAtMs: number;
    sizeBytes: number | null;
    subagentTranscripts: number | null;
    keptAtMs: number | null;
    linkedSessionId: string | null;
    annotation: 'unknown' | 'linked_without_transcript' | 'clear';
    leavesAtMs: number | null;
    externalSource?: ExternalSessionsSource;
}>;

const pageLimit = EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxItems;
type Annotation = Pick<AgentSessionInventoryItem, 'annotation' | 'linkedSessionId'>;
const unknownAnnotation: Annotation = { annotation: 'unknown', linkedSessionId: null };
const bySource = <T extends { source: LocalHistorySource }>(rows: readonly T[]) => {
    const groups = new Map<LocalHistorySource, T[]>();
    for (const row of rows) {
        const prior = groups.get(row.source);
        if (prior) prior.push(row);
        else groups.set(row.source, [row]);
    }
    return groups;
};

export function localHistorySourceKey(key: LocalHistorySourceV1): string {
    return JSON.stringify([normalizeBundledAgentRoutingId(key.agentId), key.sourceKey]);
}

export function localHistoryEntryKey({ source, candidate }: InventoryEntry): string {
    return keptSessionKey({ ...source.key, remoteSessionId: candidate.remoteSessionId });
}

/** The kept record, unless the log changed after it was kept. */
function currentKeep(candidate: IndexedExternalSessionCandidate, record: KeptSession | undefined): KeptSession | undefined {
    return record && (record.touchedMtimeMs === null
        ? candidate.updatedAtMs <= record.keptMs : Math.floor(record.touchedMtimeMs) === candidate.updatedAtMs)
        ? record : undefined;
}

/** One rule for the "Leaving soon" filter and its count. */
export function readLeavesSoon(
    entry: InventoryEntry, record: KeptSession | undefined, readLeavesAt: ReadLeavesAt | undefined, beforeMs: number,
) {
    const kept = currentKeep(entry.candidate, record);
    const dueAt = readLeavesAt?.(entry.candidate.updatedAtMs, kept) ?? null;
    return { activity: kept?.activityMs ?? entry.candidate.updatedAtMs, kept: kept !== undefined, dueAt,
        soon: dueAt !== null && dueAt <= beforeMs };
}

export function candidateLocator(candidate: IndexedExternalSessionCandidate): CandidateLocator {
    return {
        remoteSessionId: candidate.remoteSessionId,
        ...(candidate.linkData && { linkData: candidate.linkData }),
        ...(candidate.logFacts?.segments
            ? { paths: candidate.logFacts.segments.map(segment => segment.path) }
            : candidate.logFacts?.primaryPath ? { paths: [candidate.logFacts.primaryPath] } : {}),
    };
}

async function annotateInventoryRows(groups: ReadonlyMap<LocalHistorySource, readonly InventoryEntry[]>, signal?: AbortSignal) {
    const inputs = [...groups].flatMap(([source, entries]) => source.annotation
        ? [{ ...source.annotation, entries, candidates: entries.map(entry => entry.candidate) }]
        : []);
    const first = inputs[0];
    const facts = new Map<string, Annotation>();
    if (!first) return facts;
    try {
        const { annotations, annotationsIncomplete, unresolvedMatchedRows } = await annotateExternalSessionCandidateGroups({
            credentials: first.credentials, machineId: first.machineId, groups: inputs, signal,
        });
        for (const [index, input] of inputs.entries()) {
            for (const entry of input.entries) {
                const annotation = annotations[index]?.get(entry.candidate.candidateKey
                    ?? resolveExternalSessionCandidateIdentityKey(entry.candidate));
                facts.set(localHistoryEntryKey(entry), {
                    linkedSessionId: annotation?.linkedSessionId ?? null,
                    annotation: annotationsIncomplete || unresolvedMatchedRows ? 'unknown'
                        : annotation && !annotation.hasHostedTranscript ? 'linked_without_transcript' : 'clear',
                });
            }
        }
        return facts;
    } catch {
        signal?.throwIfAborted();
        return facts;
    }
}

export function createAgentSessionsInventory(deps: Readonly<{
    discover(agentIds?: readonly string[], signal?: AbortSignal): Promise<readonly LocalHistorySource[]>;
    readKept(): Promise<readonly KeptSession[]>;
    releaseStaleKeeps?(kept: readonly KeptSession[], signal?: AbortSignal): Promise<void>;
    prepareDates?(source: LocalHistorySource, signal?: AbortSignal): Promise<ReadLeavesAt>;
    now?: () => number;
    noticeMs?: number;
}>) {
    let viewCount = 0;
    let handedOffViews = 0;
    const hasView = () => viewCount + handedOffViews > 0;
    let snapshot: { task: Promise<InventorySnapshot>; abort: AbortController; pendingReads: number } | undefined;
    /** Display and search share the details of a row for the lifetime of its census. */
    const censusDetails = new WeakMap<IndexedExternalSessionCandidate, InventoryDetails>();

    function invalidate() {
        snapshot?.abort.abort();
        snapshot = undefined;
    }

    function retainView(opening = false): (handoff?: boolean) => void {
        if (opening && hasView()) {
            // A cursorless opening starts a fresh census. Outstanding readers
            // can finish against the old one.
            handedOffViews = 0;
            if (snapshot?.pendingReads) snapshot = undefined;
            else invalidate();
        } else if (handedOffViews > 0) {
            handedOffViews--;
        }
        viewCount++;
        let active = true;
        return (handoff = false) => {
            if (!active) return;
            active = false;
            viewCount--;
            // A changed reply retains this view until the next cursor-bearing
            // watch. A close between calls can only be observed at the next opening.
            if (handoff) handedOffViews++;
            if (!hasView() && !snapshot?.pendingReads) invalidate();
        };
    }

    function walk(sources: readonly LocalHistorySource[], signal?: AbortSignal): Promise<InventorySnapshot> {
        return Promise.all(sources.map(source => readLocalHistorySource(source, async () =>
            (await source.listMetadata(signal)).map(candidate => ({ source, candidate })), signal)));
    }

    async function readSnapshot(signal?: AbortSignal, sources?: readonly LocalHistorySource[]): Promise<InventorySnapshot> {
        signal?.throwIfAborted();
        if (!snapshot) {
            const abort = new AbortController();
            const snapshotSignal = abort.signal;
            const task = (async () => walk(sources ?? await deps.discover(undefined, snapshotSignal), snapshotSignal))();
            snapshot = { task, abort, pendingReads: 0 };
            void task.catch(() => {
                if (snapshot?.task === task) invalidate();
            });
        }
        // Status/list can reach the daemon just before the watch RPC. A watch
        // can retain the outstanding census, while a cold read leaves no cache.
        const observed = snapshot;
        observed.pendingReads++;
        try {
            return await timeWebLatencyPhase('storage.history.census', () => raceWithAbort(observed.task, signal));
        } finally {
            if (--observed.pendingReads === 0) {
                if (snapshot !== observed) observed.abort.abort();
                else if (!hasView()) invalidate();
            }
        }
    }

    async function roots(): Promise<readonly string[]> {
        const sources = await deps.discover();
        return (await Promise.all(sources.map(source => source.resolveRoots?.() ?? []))).flat();
    }

    function candidatePaths(entry: InventoryEntry): readonly string[] {
        const facts = entry.candidate.logFacts;
        return [
            ...(facts?.segments?.map(segment => segment.path) ?? (facts?.primaryPath ? [facts.primaryPath] : [])),
            ...(facts?.relatedPaths ?? []),
        ];
    }

    function keptIndex(records: readonly KeptSession[]) {
        return new Map(records.map(record => [keptSessionKey(record), record]));
    }

    async function enrich(
        selected: readonly InventoryEntry[],
        options: Readonly<{
            /** hydrate: a page's rows, releasing stale Keeps. annotate: only the links and titles a move to Trash needs. */
            hydrate: boolean; annotate?: boolean; signal?: AbortSignal; records?: readonly KeptSession[];
            dates?: ReadonlyMap<LocalHistorySource, ReadLeavesAt>;
            annotations?: ReadonlyMap<string, Annotation>;
            onSourceFailure?: (outcome: SourceFailure) => void;
            useCensusDetails?: true;
        }>,
    ): Promise<readonly AgentSessionInventoryItem[]> {
        if (!selected.length) return [];
        const records = keptIndex(options.records ?? await deps.readKept());
        const groups = bySource(selected);
        const annotations = options.annotations ?? (options.hydrate || options.annotate
            ? await timeWebLatencyPhase('storage.history.page-links', () => annotateInventoryRows(groups, options.signal))
            : new Map<string, Annotation>());
        const items = new Map<string, AgentSessionInventoryItem>();
        const stale: KeptSession[] = [];
        for (const [source, sourceRows] of groups) {
            for (let offset = 0; offset < sourceRows.length; offset += pageLimit) {
                options.signal?.throwIfAborted();
                const rows = sourceRows.slice(offset, offset + pageLimit);
                const original = rows.map(row => row.candidate);
                const outcome = await readLocalHistorySource(source, () => Promise.all([
                    timeWebLatencyPhase('storage.history.page-log-details', () => source.describe(original.map(candidateLocator), options.signal)),
                    options.useCensusDetails
                        ? timeWebLatencyPhase('storage.history.page-titles', () => readCensusDetails(source, original, options.signal))
                        : (options.hydrate || options.annotate) ? source.hydrate?.(original, options.signal) ?? original : original,
                ]), options.signal);
                if ('failure' in outcome) {
                    if (!options.onSourceFailure) throw outcome.failure;
                    options.onSourceFailure(outcome);
                    break;
                }
                const [logs, hydrated] = outcome.value;
                const descriptions = new Map(logs.map(log => [log.remoteSessionId, log]));
                for (const [index, entry] of rows.entries()) {
                    const key = localHistoryEntryKey(entry);
                    const candidate = hydrated[index] ?? entry.candidate;
                    const remoteSessionId = entry.candidate.remoteSessionId;
                    const log = descriptions.get(remoteSessionId);
                    const retained = records.get(key);
                    if (!log?.exists) {
                        if (retained) stale.push(retained);
                        continue;
                    }
                    const observedActivity = log.mtimeMs ?? candidate.updatedAtMs;
                    const currentActivity = Math.max(Math.floor(observedActivity), candidate.updatedAtMs);
                    const keptActivity = retained ? readKeptSessionActivity(retained, observedActivity) : null;
                    const activeRecord = keptActivity === null ? undefined : retained;
                    if (retained && !activeRecord) stale.push(retained);
                    items.set(key, {
                        ...source.key, storage: source.storage,
                        paths: log.paths, remoteSessionId,
                        title: candidate.title ?? null, project: candidate.cwd ?? null,
                        updatedAtMs: Math.floor(keptActivity ?? currentActivity),
                        sizeBytes: log.sizeBytes ?? entry.candidate.logFacts?.sizeBytes ?? null,
                        subagentTranscripts: log.subagentTranscripts,
                        keptAtMs: activeRecord?.keptMs ?? null,
                        ...(annotations.get(key) ?? unknownAnnotation),
                        leavesAtMs: options.dates?.get(source)?.(currentActivity, activeRecord) ?? null,
                        ...(source.externalSource && { externalSource: source.externalSource }),
                    });
                }
            }
        }
        if (options.hydrate && stale.length > 0) {
            await timeWebLatencyPhase('storage.history.release-stale-keeps', () => deps.releaseStaleKeeps?.(stale, options.signal));
        }
        return selected.flatMap(entry => {
            const item = items.get(localHistoryEntryKey(entry));
            return item ? [item] : [];
        });
    }

    async function readCensusDetails(
        source: LocalHistorySource, candidates: readonly IndexedExternalSessionCandidate[], signal?: AbortSignal,
    ): Promise<readonly InventoryDetails[]> {
        if (!source.hydrate) return candidates;
        const unread = candidates.filter(candidate => !censusDetails.has(candidate));
        if (unread.length) {
            const hydrated = await source.hydrate(unread, signal);
            signal?.throwIfAborted();
            for (const [index, candidate] of unread.entries()) {
                const { title = candidate.title, cwd = candidate.cwd, updatedAtMs } = hydrated[index] ?? candidate;
                censusDetails.set(candidate, { title, cwd, updatedAtMs });
            }
        }
        return candidates.map(candidate => censusDetails.get(candidate) ?? candidate);
    }

    /** The census names files only. A search also looks in the title and project that the page shows. */
    async function readSearchDetails(
        entries: readonly InventoryEntry[], onSourceFailure: (outcome: SourceFailure) => void, signal?: AbortSignal,
    ): Promise<void> {
        const unread = entries.filter(({ source, candidate }) => source.hydrate && !censusDetails.has(candidate));
        await Promise.all([...bySource(unread)].map(async ([source, rows]) => {
            signal?.throwIfAborted();
            const candidates = rows.map(row => row.candidate);
            const outcome = await readLocalHistorySource(source, () => readCensusDetails(source, candidates, signal), signal);
            if ('failure' in outcome) onSourceFailure(outcome);
        }));
    }

    async function findWithin(
        paths: readonly string[], rows: readonly InventoryEntry[], annotate = false,
    ): Promise<readonly AgentSessionInventoryItem[]> {
        if (paths.length === 0) return [];
        // The same primary-path projection is used for a table row and Storage's
        // path identity. A containing path can match several owned sessions.
        const pathIndex = createStoragePathIndex(paths, path => path);
        const known = rows.filter(entry => candidatePaths(entry).some(path => pathIndex.overlaps(path)));
        return (await enrich(known, { hydrate: false, annotate })).filter(row => row.paths?.some(path => pathIndex.overlaps(path)));
    }

    async function find(paths: readonly string[], management = false): Promise<readonly AgentSessionInventoryItem[]> {
        if (!paths.length) return [];
        const watchedSnapshot = hasView() && snapshot ? readSnapshot() : undefined;
        const watchedEntries = watchedSnapshot ? (await watchedSnapshot).flatMap(outcome => {
            if ('value' in outcome) return outcome.value;
            // A partial file census cannot prove custody of a persisted path.
            if (outcome.source.storage === 'files') throw outcome.failure;
            return [];
        }) : [];
        const known = await findWithin(paths, watchedEntries, management);
        const knownPaths = createStoragePathIndex(known.flatMap(row => row.paths ?? []), path => path);
        const remaining = paths.filter(path => !knownPaths.hasAncestor(path));
        if (!remaining.length) return known;

        const sources = (await deps.discover()).filter(source => source.storage === 'files');
        const scoped = await Promise.all(sources.map(async source => {
            const roots = await source.resolveRoots?.() ?? [];
            const related = remaining.filter(path => roots.some(root =>
                storagePathContains(root, path) || storagePathContains(path, root)));
            if (management && !source.findCandidates && (related.length || roots.length === 0) && !watchedSnapshot) {
                return (await source.listMetadata()).map(candidate => ({ source, candidate }));
            }
            if (!related.length) return [];
            const exactPaths = related.filter(path => !roots.some(root => storagePathContains(path, root)));
            const exact = exactPaths.length
                ? (await source.findCandidates?.(exactPaths) ?? []).map(candidate => ({ source, candidate }))
                : [];
            if (watchedSnapshot) return exact;
            const owned = createStoragePathIndex(exact.flatMap(candidatePaths), path => path);
            const directories = await Promise.all(related.filter(path => !owned.hasAncestor(path)).map(path =>
                roots.some(root => storagePathContains(path, root))
                || readStoragePathIdentity(path).then(identity => identity.kind === 'directory', error => {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
                    throw error;
                })));
            if (!directories.some(Boolean)) return exact;
            return (await source.listMetadata()).map(candidate => ({ source, candidate }));
        }));
        const supplemental = await findWithin(remaining, scoped.flat(), management);
        return [...new Map([...known, ...supplemental].map(row => [keptSessionKey(row), row])).values()];
    }

    async function list(
        input: Omit<LocalHistorySessionsListInputV1, 'machineId' | 'serverId'>,
        signal?: AbortSignal,
    ): Promise<Omit<LocalHistorySessionsListResultV1, 'rows'> & Readonly<{ rows: readonly AgentSessionInventoryItem[] }>> {
        const census = await readSnapshot(signal);
        const kept = await timeWebLatencyPhase('storage.history.read-keeps', deps.readKept);
        const records = keptIndex(kept);
        const selected = input.source ? localHistorySourceKey(input.source) : null;
        const search = input.search?.trim().toLowerCase();
        const project = input.project?.trim().toLowerCase();
        const failures = new Map<LocalHistorySource, UnavailableSource>();
        const noteFailure = ({ source, failure }: SourceFailure) => failures.set(source, {
            source: source.key, label: source.label, code: failure.code, retryable: failure.retryable,
        });
        const dates = new Map<LocalHistorySource, ReadLeavesAt>();
        const prepareDates = deps.prepareDates;
        const prepared = await timeWebLatencyPhase('storage.history.retention', () => Promise.all(census.map(async outcome => {
            const { source } = outcome;
            if (selected && localHistorySourceKey(source.key) !== selected) return [];
            if ('failure' in outcome) {
                noteFailure(outcome);
                return [];
            }
            if (outcome.value.length && prepareDates) {
                const result = await readLocalHistorySource(source, () => prepareDates(source, signal), signal);
                if ('failure' in result) {
                    noteFailure(result);
                    return [];
                }
                dates.set(source, result.value);
            }
            return outcome.value;
        })));
        const now = (deps.now ?? Date.now)();
        const details = ({ candidate }: InventoryEntry) => censusDetails.get(candidate) ?? candidate;
        const matches = (entry: InventoryEntry) => {
            const { candidate } = entry;
            const { title, cwd } = details(entry);
            return (!input.projectPath || cwd === input.projectPath)
                && (!project || cwd?.toLowerCase().includes(project) === true)
                && (!search || [candidate.remoteSessionId, cwd, title, candidate.logFacts?.primaryPath]
                    .some(value => value?.toLowerCase().includes(search)));
        };
        let inventoried = prepared.flat().flatMap(entry => {
            const cwd = details(entry).cwd;
            if (input.projectPath && cwd && cwd !== input.projectPath) return [];
            const { soon, kept, ...facts } = readLeavesSoon(entry, records.get(localHistoryEntryKey(entry)),
                dates.get(entry.source), now + (deps.noticeMs ?? 0));
            return (input.leavingSoon && !soon) || (input.kept && !kept) ? [] : [{ entry, ...facts }];
        });
        let annotations: ReadonlyMap<string, Annotation> | undefined;
        let annotationsIncomplete = false;
        if (input.linked) {
            const linked = await timeWebLatencyPhase('storage.history.filter-links', () =>
                annotateInventoryRows(bySource(inventoried.map(row => row.entry)), signal));
            annotations = linked;
            inventoried = inventoried.filter(({ entry }) => {
                const facts = linked.get(localHistoryEntryKey(entry));
                if (facts?.linkedSessionId != null) return true;
                if (!facts || facts.annotation === 'unknown') annotationsIncomplete = true;
                return false;
            });
        }
        if (search || project) {
            await timeWebLatencyPhase('storage.history.search-titles', () =>
                readSearchDetails(inventoried.flatMap(({ entry }) => matches(entry) ? [] : [entry]), noteFailure, signal));
        }
        const rows = inventoried.filter(({ entry }) => matches(entry));
        rows.sort((a, b) => {
            switch (input.sort) {
                case 'oldest': return a.activity - b.activity;
                case 'largest': return (b.entry.candidate.logFacts?.sizeBytes ?? -1) - (a.entry.candidate.logFacts?.sizeBytes ?? -1);
                case 'leaving': return (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || b.activity - a.activity;
                default: return b.activity - a.activity;
            }
        });
        const offset = input.cursor === undefined ? 0 : Number(input.cursor);
        if (!Number.isSafeInteger(offset) || offset < 0) {
            throw new ExternalSessionProviderFailureError({
                code: 'invalid_request', operation: 'localHistory', message: 'Invalid Local History pagination cursor',
            });
        }
        const end = offset + Math.min(input.pageSize ?? pageLimit, pageLimit);
        const page = await enrich(rows.slice(offset, end).map(row => row.entry), {
            hydrate: true, records: kept, signal, dates, annotations, onSourceFailure: noteFailure, useCensusDetails: true,
        });
        // Use the census and details already read for search or the selected page.
        const paths = new Set<string>();
        let complete = failures.size === 0 && !annotationsIncomplete
            && (!(project || input.projectPath) || inventoried.every(({ entry }) => Boolean(details(entry).cwd)));
        for (const { entry } of rows) {
            const cwd = details(entry).cwd;
            if (cwd) paths.add(cwd);
            else complete = false;
        }
        return {
            rows: page, nextCursor: end < rows.length ? String(end) : null, totalCount: rows.length,
            projectFacets: { paths: [...paths].sort(), complete },
            ...(annotationsIncomplete ? { annotationsIncomplete: true } : {}),
            ...(failures.size > 0 && { unavailableSources: census.flatMap(({ source }) => {
                const row = failures.get(source);
                return row ? [row] : [];
            }) }),
        };
    }

    return { retainView, invalidate, readSnapshot, walk, enrich, roots, find, findWithin, list };
}

export type AgentSessionsInventory = ReturnType<typeof createAgentSessionsInventory>;
