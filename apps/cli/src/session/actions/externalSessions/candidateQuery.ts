import { createHash } from 'node:crypto';
import { chmod, mkdir, opendir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type {
    PluginContributionIdentityV1,
    PluginSourceCustodyV1,
} from '@happier-dev/protocol';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { resolveExternalSessionCandidateIdentityKey } from '@happier-dev/plugin-sdk/sessions/external';

import {
    ExternalSessionProviderFailureError,
    type ExternalSessionCandidatesPage,
} from '@/session/external/providerOps';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';
import { isManagedSessionDirectoryPath } from '@/session/creation/managedSessionDirectories';
import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';

import { logExternalSessionsInternalError } from './responseErrors';

/**
 * External Sessions Browse, host side.
 *
 * Every Agent source serves Browse in its own newest-activity-first order from
 * a cheap per-row fact (file mtime, provider recency) and reads heads only for
 * the rows a page shows (`pageExternalSessionCandidatesByActivity` in the
 * plugin SDK). The host therefore serves each page straight from the Agent:
 * there is no whole-corpus candidate index, crawl or preparation phase. What
 * the host keeps is the Agent's opaque per-row checkpoint
 * (`candidateIndexState`) for rows it has shown or searched, so reopening
 * Browse re-reads no unchanged head. The Agent validates each checkpoint
 * against its own source facts; the host never interprets it.
 */

const RETIRED_INDEX_CURSOR_PREFIX = 'happier_external_candidate_index_v1:';
const ROW_STATE_STORE_VERSION = 1;

type StrictJson =
    | null
    | boolean
    | number
    | string
    | readonly StrictJson[]
    | Readonly<{ [key: string]: StrictJson }>;

type StrictJsonObject = Readonly<{ [key: string]: StrictJson }>;


function digest(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

type CandidateIndexKeys = Readonly<{
    agentKey: string;
    sourceKey: string;
    sourceCustody: PluginSourceCustodyV1 | null;
}>;

type CandidateIndexIdentity = Readonly<{
    agentIdentity: PluginContributionIdentityV1;
    source: unknown;
}>;

function resolveKeys(
    agentIdentity: PluginContributionIdentityV1,
    source: unknown,
    sourceCustody: PluginSourceCustodyV1 | null,
): CandidateIndexKeys {
    const agentKey = digest(`${agentIdentity.pluginId}\u0000${agentIdentity.localId}`);
    const sourceKey = digest(createCanonicalJsonSigningInput(source));
    return Object.freeze({
        agentKey,
        sourceKey,
        sourceCustody,
    });
}

function candidateIndexRoot(activeServerDir: string): string {
    return join(
        activeServerDir,
        'external-sessions',
        'candidate-indexes',
        'v1',
    );
}

/**
 * One private directory per Agent/source holds the per-row checkpoint store
 * (`row-state.json`). `index.json`, its `index.rows.jsonl` append log and the
 * `threads/` index are the retired whole-corpus candidate index; the first
 * checkpoint write removes them.
 */
function resolvePaths(
    activeServerDir: string,
    keys: CandidateIndexKeys,
): Readonly<{ directory: string; statePath: string; lockPath: string; retiredIndexPaths: readonly string[] }> {
    const directory = join(
        candidateIndexRoot(activeServerDir),
        keys.agentKey,
        keys.sourceKey,
    );
    return Object.freeze({
        directory,
        statePath: join(directory, 'row-state.json'),
        lockPath: join(directory, 'index.lock'),
        retiredIndexPaths: Object.freeze([
            join(directory, 'index.json'),
            join(directory, 'index.rows.jsonl'),
            join(directory, 'threads'),
        ]),
    });
}

async function retireExternalSessionCandidateIndexAtPaths(
    paths: ReturnType<typeof resolvePaths>,
    signal?: AbortSignal,
): Promise<void> {
    if (signal?.aborted) return;
    await withCandidateIndexLock(paths.lockPath, signal, async () => {
        if (signal?.aborted) return;
        rowStateCache.delete(paths.statePath);
        await Promise.all([
            rm(paths.statePath, { force: true }),
            ...paths.retiredIndexPaths.map((retired) => rm(retired, { recursive: true, force: true })),
        ]);
    });
    if (signal?.aborted) return;
    rowStateCache.delete(paths.statePath);
    await rm(paths.directory, { recursive: true, force: true });
}

/**
 * Retires only the persisted candidate index owned by one exact Agent/source
 * identity. The shared index lock serializes retirement behind any write that
 * is already in flight; the caller retires its cancellation signal first so no
 * later write can reacquire the lock and recreate the directory. The payload is
 * removed while holding the lock; the now-empty directory is removed only after
 * lock release so the lock owner can verify and release its own custody file.
 */
export async function retireExternalSessionCandidateIndex(params: Readonly<{
    activeServerDir: string;
    agentIdentity: PluginContributionIdentityV1;
    source: unknown;
}>): Promise<void> {
    const paths = resolvePaths(
        params.activeServerDir,
        resolveKeys(params.agentIdentity, params.source, null),
    );
    await retireExternalSessionCandidateIndexAtPaths(paths);
}

function isCandidateIndexStorageKey(value: string): boolean {
    return /^[a-f0-9]{64}$/u.test(value);
}

async function* readCandidateIndexDirectoryNames(path: string): AsyncGenerator<string> {
    let directory: Awaited<ReturnType<typeof opendir>>;
    try {
        directory = await opendir(path);
    } catch (error: unknown) {
        if (
            typeof error === 'object'
            && error !== null
            && 'code' in error
            && error.code === 'ENOENT'
        ) {
            return;
        }
        throw error;
    }
    for await (const entry of directory) {
        if (entry.isDirectory() && isCandidateIndexStorageKey(entry.name)) {
            yield entry.name;
        }
    }
}

/**
 * At successful configured-source admission, removes stale private candidate
 * indexes from the existing versioned layout. This is intentionally a rebuild
 * boundary reconciliation, not a background cleaner: the admitted source set
 * is the sole authority for which Agent/source identities may retain an index.
 */
export async function reconcileExternalSessionCandidateIndexes(params: Readonly<{
    activeServerDir: string;
    admitted: readonly CandidateIndexIdentity[];
    signal?: AbortSignal;
}>): Promise<void> {
    if (params.signal?.aborted) return;
    const retainedSourceKeysByAgentKey = new Map<string, Set<string>>();
    for (const identity of params.admitted) {
        const keys = resolveKeys(identity.agentIdentity, identity.source, null);
        const retainedSourceKeys = retainedSourceKeysByAgentKey.get(keys.agentKey) ?? new Set<string>();
        retainedSourceKeys.add(keys.sourceKey);
        retainedSourceKeysByAgentKey.set(keys.agentKey, retainedSourceKeys);
    }
    const root = candidateIndexRoot(params.activeServerDir);
    const agentKeys: string[] = [];
    for await (const agentKey of readCandidateIndexDirectoryNames(root)) {
        if (params.signal?.aborted) return;
        agentKeys.push(agentKey);
    }
    const stalePerAgent = await Promise.all(agentKeys.map(async (agentKey) => {
        if (params.signal?.aborted) return [];
        const retainedSourceKeys = retainedSourceKeysByAgentKey.get(agentKey);
        const agentDirectory = join(root, agentKey);
        const stalePaths: ReturnType<typeof resolvePaths>[] = [];
        for await (const sourceKey of readCandidateIndexDirectoryNames(agentDirectory)) {
            if (params.signal?.aborted) return [];
            if (retainedSourceKeys?.has(sourceKey)) continue;
            stalePaths.push(resolvePaths(params.activeServerDir, {
                agentKey,
                sourceKey,
                sourceCustody: null,
            }));
        }
        return stalePaths;
    }));
    if (params.signal?.aborted) return;
    const allStale = stalePerAgent.flat();
    const outcomes = await Promise.allSettled(
        allStale.map((paths) => retireExternalSessionCandidateIndexAtPaths(paths, params.signal)),
    );
    for (const outcome of outcomes) {
        if (outcome.status === 'rejected') throw outcome.reason;
    }
}

async function ensurePrivateDirectory(path: string): Promise<void> {
    await mkdir(path, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') await chmod(path, 0o700);
}

/**
 * Serializes checkpoint-store writes and retirement for one Agent/source. A
 * browse that was superseded or closed stops queueing (its signal is the
 * admission fence); an effect that already holds the lock is never interrupted.
 */
async function withCandidateIndexLock<TResult>(
    lockPath: string,
    signal: AbortSignal | undefined,
    effect: () => Promise<TResult>,
): Promise<TResult> {
    return await withJsonOwnerFileLock({
        lockPath,
        timeoutMs: 15_000,
        staleAfterMs: 30_000,
        errorCode: 'external_session_candidate_index_lock_timeout',
        pollIntervalMs: 10,
        ...(signal === undefined ? {} : { signal }),
    }, effect);
}

function readStrictJson(value: unknown): StrictJson | null {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (Array.isArray(value)) {
        const items = value.map(readStrictJson);
        return items.some((item, index) => item === null && value[index] !== null)
            ? null
            : Object.freeze(items as StrictJson[]);
    }
    if (!value || typeof value !== 'object') return null;
    const record = value as Readonly<Record<string, unknown>>;
    const parsed = Object.create(null) as Record<string, StrictJson>;
    for (const [key, item] of Object.entries(record)) {
        const next = readStrictJson(item);
        if (next === null && item !== null) return null;
        parsed[key] = next;
    }
    return Object.freeze(parsed);
}

type CandidateRowStateStore = ReadonlyMap<string, StrictJsonObject>;

type RowStateStatKey = Readonly<{
    dev: bigint;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
}>;

type CachedRowStateEntry = Readonly<{
    statKey: RowStateStatKey;
    store: CandidateRowStateStore;
}>;

const MAX_ROW_STATE_CACHE_ENTRIES = 64;
const rowStateCache = new Map<string, CachedRowStateEntry>();

function sameRowStateStatKey(left: RowStateStatKey, right: RowStateStatKey): boolean {
    return left.dev === right.dev
        && left.ino === right.ino
        && left.size === right.size
        && left.mtimeNs === right.mtimeNs
        && left.ctimeNs === right.ctimeNs;
}

async function readRowStateStatKey(statePath: string): Promise<RowStateStatKey | null> {
    try {
        const info = await stat(statePath, { bigint: true });
        return {
            dev: info.dev,
            ino: info.ino,
            size: info.size,
            mtimeNs: info.mtimeNs,
            ctimeNs: info.ctimeNs,
        };
    } catch {
        return null;
    }
}

function setRowStateCacheEntry(statePath: string, entry: CachedRowStateEntry): void {
    rowStateCache.delete(statePath);
    rowStateCache.set(statePath, entry);
    if (rowStateCache.size > MAX_ROW_STATE_CACHE_ENTRIES) {
        const oldestKey = rowStateCache.keys().next().value;
        if (oldestKey !== undefined) {
            rowStateCache.delete(oldestKey);
        }
    }
}

function readStrictJsonObject(value: unknown): StrictJsonObject | null {
    const parsed = readStrictJson(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as StrictJsonObject : null;
}

async function readCandidateRowStateStore(statePath: string): Promise<CandidateRowStateStore> {
    const statKey = await readRowStateStatKey(statePath);
    if (!statKey) {
        rowStateCache.delete(statePath);
        return new Map();
    }
    const cached = rowStateCache.get(statePath);
    if (cached && sameRowStateStatKey(cached.statKey, statKey)) {
        setRowStateCacheEntry(statePath, cached);
        return cached.store;
    }
    const store = new Map<string, StrictJsonObject>();
    let raw: string;
    try {
        raw = await readFile(statePath, 'utf8');
    } catch {
        rowStateCache.delete(statePath);
        return store;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        // A torn or foreign file is a lost checkpoint set; heads are re-read.
        setRowStateCacheEntry(statePath, { statKey, store });
        return store;
    }
    const rows = parsed && typeof parsed === 'object' && Reflect.get(parsed, 'v') === ROW_STATE_STORE_VERSION
        ? Reflect.get(parsed, 'rows')
        : null;
    if (!rows || typeof rows !== 'object' || Array.isArray(rows)) {
        setRowStateCacheEntry(statePath, { statKey, store });
        return store;
    }
    for (const [identity, value] of Object.entries(rows as Record<string, unknown>)) {
        const state = readStrictJsonObject(value);
        if (state) store.set(identity, state);
    }
    setRowStateCacheEntry(statePath, { statKey, store });
    return store;
}

/**
 * Records the checkpoints the Agent returned for the rows this page served.
 * Only changed checkpoints cause a write; a page of unchanged rows writes
 * nothing. A source the Live source-set owner already retired is not
 * recreated.
 */
async function recordCandidateRowStates(params: Readonly<{
    paths: ReturnType<typeof resolvePaths>;
    keys: CandidateIndexKeys;
    candidates: ExternalSessionCandidatesPage['candidates'];
    known: CandidateRowStateStore;
    readRetainedIndexIdentities?: () => readonly CandidateIndexIdentity[];
    signal?: AbortSignal;
}>): Promise<void> {
    const changed = new Map<string, StrictJsonObject>();
    for (const candidate of params.candidates) {
        const state = readStrictJsonObject(Reflect.get(candidate as object, 'candidateIndexState'));
        if (!state) continue;
        let identity: string;
        try {
            identity = resolveExternalSessionCandidateIdentityKey(candidate);
        } catch {
            continue;
        }
        const previous = params.known.get(identity);
        if (previous && createCanonicalJsonSigningInput(previous) === createCanonicalJsonSigningInput(state)) continue;
        changed.set(identity, state);
    }
    if (changed.size === 0) return;
    const retained = params.readRetainedIndexIdentities?.();
    if (retained && !retained.some((identity) => {
        const retainedKeys = resolveKeys(identity.agentIdentity, identity.source, null);
        return retainedKeys.agentKey === params.keys.agentKey && retainedKeys.sourceKey === params.keys.sourceKey;
    })) return;
    await ensurePrivateDirectory(params.paths.directory);
    await withCandidateIndexLock(params.paths.lockPath, params.signal, async () => {
        const current = new Map(await readCandidateRowStateStore(params.paths.statePath));
        for (const [identity, state] of changed) current.set(identity, state);
        await writeJsonAtomic(params.paths.statePath, {
            v: ROW_STATE_STORE_VERSION,
            rows: Object.fromEntries(current),
        });
        const writtenStatKey = await readRowStateStatKey(params.paths.statePath);
        if (writtenStatKey) {
            setRowStateCacheEntry(params.paths.statePath, { statKey: writtenStatKey, store: current });
        } else {
            rowStateCache.delete(params.paths.statePath);
        }
        await Promise.all(params.paths.retiredIndexPaths.map((retired) => rm(retired, { recursive: true, force: true })));
    });
}

/**
 * Fresh display metadata for the selected page only (for example native thread
 * names). Count, order and identity are the Agent page's.
 */
async function hydrateSelectedPage(
    page: ExternalSessionCandidatesPage,
    hydrateCandidates: NonNullable<ExternalSessionCandidateQueryRequest['hydrateCandidates']>,
): Promise<ExternalSessionCandidatesPage> {
    if (page.candidates.length === 0) return page;
    const enriched = await hydrateCandidates(page.candidates);
    if (enriched.length !== page.candidates.length || enriched.some((candidate, index) =>
        resolveExternalSessionCandidateIdentityKey(candidate)
            !== resolveExternalSessionCandidateIdentityKey(page.candidates[index]!)
    )) {
        throw new ExternalSessionProviderFailureError({
            code: 'agent_error', operation: 'hydrateCandidates', retryable: false,
            message: 'External-session candidate hydration changed the selected page',
        });
    }
    return Object.freeze({
        ...page,
        candidates: Object.freeze(page.candidates.map((candidate, index) => {
            const metadata = enriched[index]!;
            return Object.freeze({
                ...candidate,
                ...(metadata.title === undefined ? {} : { title: metadata.title }),
                ...(metadata.cwd === undefined ? {} : { cwd: metadata.cwd }),
                ...(metadata.messageCount === undefined ? {} : { messageCount: metadata.messageCount }),
            });
        })),
    });
}

export { resolveExternalSessionCandidateIdentityKey };

function publishCandidatePage(
    page: ExternalSessionCandidatesPage,
    maxItems: number,
    maxBytes: number,
): ExternalSessionCandidatesPage {
    const published = Object.freeze({
        ...page,
        candidates: Object.freeze(page.candidates.map((candidate) => {
            const { candidateIndexState: _candidateIndexState, ...publicCandidate } = candidate;
            return Object.freeze({
                ...publicCandidate,
                candidateKey: resolveExternalSessionCandidateIdentityKey(candidate),
            });
        })),
    });
    if (
        published.candidates.length > maxItems
        || Buffer.byteLength(JSON.stringify(published), 'utf8') > maxBytes
    ) {
        throw new ExternalSessionProviderFailureError({
            code: 'agent_error',
            operation: 'listCandidates',
            message: 'External-session candidate result exceeded its item or serialized-byte budget',
            retryable: false,
        });
    }
    return published;
}

/**
 * The continuation the caller sent can no longer address a page: the Agent no
 * longer recognises it (its source changed shape, or it was minted by the
 * retired candidate index). Its only recovery is to drop it and list from the
 * root, so it is one typed outcome rather than a request error the caller could
 * usefully retry. Retrying a dead cursor can only fail again.
 */
export class ExternalSessionCandidateIndexCursorResetError extends Error {
    constructor() {
        super('External-session candidate index continuation is no longer addressable');
        this.name = 'ExternalSessionCandidateIndexCursorResetError';
    }
}

export function isExternalSessionCandidateIndexCursorResetError(
    error: unknown,
): error is ExternalSessionCandidateIndexCursorResetError {
    return error instanceof ExternalSessionCandidateIndexCursorResetError;
}

function invalidCursor(): never {
    throw new ExternalSessionCandidateIndexCursorResetError();
}

type ExternalSessionCandidateQueryRequest = Readonly<{
    activeServerDir: string | null;
    agentIdentity: PluginContributionIdentityV1;
    source: unknown;
    cursor?: string;
    limit: number;
    maxBytes?: number;
    searchTerm?: string;
    searchMode?: 'fast' | 'full';
    searchTarget?: 'metadata' | 'content';
    /** List the Agent's internal threads too. */
    includeThreads?: boolean;
    /** Durable source custody of the Agent runtime that will serve this query. */
    agentSourceCustody: PluginSourceCustodyV1;
    /** Existing Live source-set projection; omitted by ordinary retained compositions. */
    readRetainedIndexIdentities?: () => readonly CandidateIndexIdentity[];
    /**
     * The caller's cancellation. It reaches the Agent leaf through the request
     * closures below and fences checkpoint-store lock admission here.
     */
    signal?: AbortSignal;
    listCandidates(request: Readonly<{
        cursor?: string;
        limit: number;
        searchTerm?: string;
        searchMode?: 'fast' | 'full';
        searchTarget?: 'metadata' | 'content';
        includeThreads?: boolean;
        readCandidateIndexState?(candidate: Readonly<{
            remoteSessionId: string;
            linkData?: StrictJsonObject;
        }>): StrictJsonObject | undefined;
    }>): Promise<ExternalSessionCandidatesPage>;
    /** Fresh display metadata for this selected page; never stored in the index. */
    hydrateCandidates?(
        candidates: readonly ExternalSessionCandidatesPage['candidates'][number][],
    ): Promise<readonly ExternalSessionCandidatesPage['candidates'][number][]>;
}>;

export async function executeExternalSessionCandidateQuery(params: ExternalSessionCandidateQueryRequest): Promise<ExternalSessionCandidatesPage> {
    const candidatePolicy = EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates;
    const limit = Math.min(
        candidatePolicy.maxItems,
        Math.max(1, Math.trunc(params.limit)),
    );
    const maxBytes = params.maxBytes === undefined
        ? candidatePolicy.maxSerializedBytes
        : Number.isSafeInteger(params.maxBytes) && params.maxBytes > 0
            ? Math.min(params.maxBytes, candidatePolicy.maxSerializedBytes)
            : 0;
    if (maxBytes === 0) {
        throw new ExternalSessionProviderFailureError({
            code: 'invalid_request',
            operation: 'listCandidates',
            message: 'External-session candidate result byte budget is invalid',
            retryable: false,
        });
    }
    if (params.cursor?.startsWith(RETIRED_INDEX_CURSOR_PREFIX)) invalidCursor();
    const activeServerDir = params.activeServerDir;
    const checkpoint = activeServerDir === null ? null : (() => {
        const keys = resolveKeys(params.agentIdentity, params.source, params.agentSourceCustody);
        return { keys, paths: resolvePaths(activeServerDir, keys) };
    })();
    const known = checkpoint && await readCandidateRowStateStore(checkpoint.paths.statePath);
    const readCandidateIndexState = (candidate: Readonly<{
        remoteSessionId: string;
        linkData?: StrictJsonObject;
    }>): StrictJsonObject | undefined => {
        try {
            return known?.get(resolveExternalSessionCandidateIdentityKey(candidate));
        } catch {
            return undefined;
        }
    };
    let page: ExternalSessionCandidatesPage;
    try {
        page = await params.listCandidates({
            ...(params.cursor ? { cursor: params.cursor } : {}),
            limit,
            ...(params.searchTerm ? { searchTerm: params.searchTerm } : {}),
            ...(params.searchMode ? { searchMode: params.searchMode } : {}),
            ...(params.searchTarget ? { searchTarget: params.searchTarget } : {}),
            ...(params.includeThreads ? { includeThreads: true } : {}),
            ...(checkpoint ? { readCandidateIndexState } : {}),
        });
    } catch (error) {
        if (params.cursor && error instanceof ExternalSessionProviderFailureError && error.code === 'source_invalid') {
            invalidCursor();
        }
        throw error;
    }
    params.signal?.throwIfAborted();
    try {
        if (checkpoint && known) await recordCandidateRowStates({
            ...checkpoint,
            candidates: page.candidates,
            known,
            ...(params.readRetainedIndexIdentities ? { readRetainedIndexIdentities: params.readRetainedIndexIdentities } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
        });
    } catch (error) {
        params.signal?.throwIfAborted();
        // Checkpoints only avoid future head reads. The Agent's page is already authoritative.
        logExternalSessionsInternalError('external_session.candidate_checkpoint_write', error);
    }
    const unsearched = !params.searchTerm && params.searchTarget !== 'content';
    const selected = unsearched && params.hydrateCandidates
        ? await hydrateSelectedPage(page, params.hydrateCandidates)
        : page;
    return publishCandidatePage({
        ...selected,
        candidates: selected.candidates.filter(candidate => !candidate.cwd || !isManagedSessionDirectoryPath(candidate.cwd)),
    }, limit, maxBytes);
}
