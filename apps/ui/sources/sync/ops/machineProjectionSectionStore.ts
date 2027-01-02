import { z } from 'zod/mini';

import { readBrowserRecord, readBrowserRecords, updateBrowserRecords } from '@/sync/domains/state/browserRecordStorage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/**
 * The device copy of an Account's daemon projection section bodies (the plugin
 * catalogue: package, Agent, Action, Resource, Settings-field and contribution
 * declarations; never Session content, setting values or secrets), so a page
 * reload reads the Machine's manifest and only the bodies whose digests it
 * does not already hold. Bodies are content-addressed: a digest never names
 * different bytes, so a held body needs no other freshness check.
 *
 * One Account per Home: storing for another Account on the same Home deletes
 * the previous Account's bodies, and signing out deletes them
 * (`forgetDaemonProjectionSectionStore`). Each Home keeps only the bodies its
 * Machines' latest manifests use.
 *
 * Web only: the store is the app's IndexedDB record owner. Native processes
 * have no IndexedDB, and their in-memory section pool already outlives
 * navigation; the measured cost is the web page reload.
 */
function hasDeviceStore(): boolean {
    return typeof indexedDB !== 'undefined';
}

export type DaemonProjectionSectionStore = Readonly<{
    /** True when the device already retains stored section bodies for this Account and Machine target. */
    hasStoredBodies(): Promise<boolean>;
    /** The stored bodies for these digests; the reader verifies each digest. */
    read(digests: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;
    /** Records the bodies a Machine's admitted manifest used, storing those read from the Machine. */
    retain(params: Readonly<{
        projectionDigest: string;
        used: readonly string[];
        fetched: ReadonlyMap<string, readonly string[]>;
    }>): Promise<void>;
}>;

const PREFIX = 'daemon-projection-sections-v1:';

const IndexSchema = z.object({
    v: z.literal(1),
    accountId: z.string(),
    targets: z.record(z.string(), z.object({ projectionDigest: z.string(), digests: z.array(z.string()) })),
    stored: z.array(z.string()),
});
type SectionStoreIndex = z.infer<typeof IndexSchema>;
const BodySchema = z.array(z.string());

function indexKey(serverId: string): string {
    return `${PREFIX}${encodeURIComponent(serverId)}`;
}

function bodyKey(serverId: string, accountId: string, digest: string): string {
    return `${PREFIX}${encodeURIComponent(serverId)}:${encodeURIComponent(accountId)}:${digest}`;
}

function parseJson<T>(raw: string | undefined, schema: z.ZodMiniType<T>): T | null {
    if (raw === undefined) return null;
    try {
        const parsed = schema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

let failureReported = false;
function reportFailure(operation: 'read' | 'retain' | 'forget'): void {
    if (failureReported) return;
    failureReported = true;
    // One diagnostic per process, without Account ids, digests or storage error prose.
    console.warn('[projection-sections] Device storage failed; reading sections from the Machine.', { operation });
}

// One Home's writes run in order, so a reader after a store sees it.
// Concurrent read-only index probes share one read after any queued write so
// multi-Machine cold/warm starts never serialize RPC dispatch behind IndexedDB.
const queues = new Map<string, Promise<unknown>>();
const indexReads = new Map<string, Promise<SectionStoreIndex | null>>();
function enqueue<T>(serverId: string, operation: () => Promise<T>): Promise<T> {
    indexReads.delete(serverId);
    const run = (queues.get(serverId) ?? Promise.resolve()).then(operation, operation);
    const settled = run.then(() => undefined, () => undefined);
    queues.set(serverId, settled);
    void settled.then(() => { if (queues.get(serverId) === settled) queues.delete(serverId); });
    return run;
}

async function readIndex(serverId: string): Promise<SectionStoreIndex | null> {
    return parseJson(await readBrowserRecord(indexKey(serverId)), IndexSchema);
}

function readIndexShared(serverId: string): Promise<SectionStoreIndex | null> {
    const existing = indexReads.get(serverId);
    if (existing) return existing;
    const pendingWrite = queues.get(serverId);
    const read = pendingWrite
        ? pendingWrite.then(() => readIndex(serverId), () => readIndex(serverId))
        : readIndex(serverId);
    indexReads.set(serverId, read);
    void read.then(
        () => { if (indexReads.get(serverId) === read) indexReads.delete(serverId); },
        () => { if (indexReads.get(serverId) === read) indexReads.delete(serverId); },
    );
    return read;
}

export function openDaemonProjectionSectionStore(scope: ServerAccountScope, targetKey: string): DaemonProjectionSectionStore | null {
    if (!hasDeviceStore()) return null;
    const { serverId, accountId } = scope;
    return Object.freeze({
        hasStoredBodies: () => readIndexShared(serverId).then(
            index => index?.accountId === accountId && (index.targets[targetKey]?.digests.length ?? 0) > 0,
        ).catch(() => { reportFailure('read'); return false; }),
        read: (digests) => enqueue(serverId, async () => {
            const keys = digests.map(digest => bodyKey(serverId, accountId, digest));
            const records = await readBrowserRecords([indexKey(serverId), ...keys]);
            const index = parseJson(records.get(indexKey(serverId)), IndexSchema);
            const bodies = new Map<string, readonly string[]>();
            if (index?.accountId !== accountId) return bodies;
            const stored = new Set(index.stored);
            for (const digest of digests) {
                const body = stored.has(digest) ? parseJson(records.get(bodyKey(serverId, accountId, digest)), BodySchema) : null;
                if (body) bodies.set(digest, body);
            }
            return bodies;
        }).catch(() => { reportFailure('read'); return new Map<string, readonly string[]>(); }),
        retain: ({ projectionDigest, used, fetched }) => enqueue(serverId, async () => {
            const previous = await readIndex(serverId);
            if (previous?.accountId === accountId) {
                const prior = previous.targets[targetKey];
                const priorStored = new Set(previous.stored);
                const targetUnchanged = prior?.projectionDigest === projectionDigest
                    && used.every(digest => prior.digests.includes(digest));
                if (targetUnchanged) {
                    const referenced = new Set(Object.values(previous.targets).flatMap(target => target.digests));
                    let hasMissingFetched = false;
                    for (const digest of fetched.keys()) {
                        if (referenced.has(digest) && !priorStored.has(digest)) {
                            hasMissingFetched = true;
                            break;
                        }
                    }
                    if (!hasMissingFetched && previous.stored.every(digest => referenced.has(digest))) return;
                }
            }
            await updateBrowserRecords([indexKey(serverId)], current => {
                const currentIndexRaw = current.get(indexKey(serverId));
                const index = parseJson(currentIndexRaw, IndexSchema);
                const sameAccount = index?.accountId === accountId;
                const targets = sameAccount ? { ...index.targets } : {};
                const prior = targets[targetKey];
                targets[targetKey] = { projectionDigest,
                    digests: prior?.projectionDigest === projectionDigest ? [...new Set([...prior.digests, ...used])] : [...used] };
                const referenced = new Set(Object.values(targets).flatMap(target => target.digests));
                const values = new Map<string, string | undefined>();
                const stored = new Set<string>();
                const previouslyStored = new Set<string>();
                for (const digest of index?.stored ?? []) {
                    if (sameAccount && referenced.has(digest)) {
                        stored.add(digest);
                        previouslyStored.add(digest);
                    } else {
                        values.set(bodyKey(serverId, index!.accountId, digest), undefined);
                    }
                }
                for (const [digest, body] of fetched) {
                    if (!referenced.has(digest)) continue;
                    if (!previouslyStored.has(digest)) {
                        values.set(bodyKey(serverId, accountId, digest), JSON.stringify(body));
                    }
                    stored.add(digest);
                }
                const nextIndexRaw = JSON.stringify({ v: 1, accountId, targets, stored: [...stored] } satisfies SectionStoreIndex);
                if (values.size > 0 || nextIndexRaw !== currentIndexRaw) {
                    values.set(indexKey(serverId), nextIndexRaw);
                }
                return { values, result: undefined };
            });
        }).catch(() => reportFailure('retain')),
    });
}

/** Signing out forgets this Account's stored sections on its Home. */
export function forgetDaemonProjectionSectionStore(scope: ServerAccountScope): Promise<void> {
    if (!hasDeviceStore()) return Promise.resolve();
    const { serverId, accountId } = scope;
    return enqueue(serverId, async () => {
        const previous = await readIndex(serverId);
        if (previous?.accountId !== accountId) return;
        await updateBrowserRecords([indexKey(serverId)], current => {
            const index = parseJson(current.get(indexKey(serverId)), IndexSchema);
            if (index?.accountId !== accountId) return { values: new Map(), result: undefined };
            const keys = index.stored.map(digest => bodyKey(serverId, accountId, digest));
            return { values: new Map([indexKey(serverId), ...keys].map(key => [key, undefined])), result: undefined };
        });
    }).catch(() => reportFailure('forget'));
}
