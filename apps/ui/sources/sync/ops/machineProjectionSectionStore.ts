import { z } from 'zod/mini';

import { onBrowserRecordsCleared, readBrowserRecord, readBrowserRecords, updateBrowserRecords } from '@/sync/domains/state/browserRecordStorage';
import { usesVolatileBrowserStorage } from '@/sync/domains/state/persistenceStorage';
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
    /** Synchronous advisory check: true when the device already retains stored section bodies for this Account and Machine target. */
    hasStoredBodies(): boolean;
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
const HINT_PREFIX = 'daemon-projection-sections-hint-v1:';

const IndexSchema = z.object({
    v: z.literal(1),
    accountId: z.string(),
    targets: z.record(z.string(), z.object({ projectionDigest: z.string(), digests: z.array(z.string()) })),
    stored: z.array(z.string()),
});
type SectionStoreIndex = z.infer<typeof IndexSchema>;
const HintSchema = z.object({
    v: z.literal(1),
    accountId: z.string(),
    targets: z.array(z.string()),
});
type SectionStorePresenceHint = Readonly<{ accountId: string; targets: readonly string[] }>;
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
const queues = new Map<string, Promise<unknown>>();
const presenceHintsByServer = new Map<string, SectionStorePresenceHint | null>();

function hintKey(serverId: string): string {
    return `${HINT_PREFIX}${encodeURIComponent(serverId)}`;
}

function readPresenceHint(serverId: string): SectionStorePresenceHint | null {
    if (presenceHintsByServer.has(serverId)) return presenceHintsByServer.get(serverId) ?? null;
    if (typeof localStorage === 'undefined' || usesVolatileBrowserStorage()) return null;
    try {
        const parsed = parseJson(localStorage.getItem(hintKey(serverId)) ?? undefined, HintSchema);
        const hint = parsed ? Object.freeze({ accountId: parsed.accountId, targets: parsed.targets }) : null;
        presenceHintsByServer.set(serverId, hint);
        return hint;
    } catch {
        return null;
    }
}

function writePresenceHint(serverId: string, hint: SectionStorePresenceHint | null): void {
    const normalized = hint && hint.targets.length > 0
        ? Object.freeze({ accountId: hint.accountId, targets: [...hint.targets] })
        : null;
    presenceHintsByServer.set(serverId, normalized);
    if (typeof localStorage === 'undefined' || usesVolatileBrowserStorage()) return;
    try {
        const key = hintKey(serverId);
        if (!normalized) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify({ v: 1, accountId: normalized.accountId, targets: [...normalized.targets] }));
    } catch { /* Advisory hint only; IndexedDB stays authoritative. */ }
}

function presenceHintFromIndex(index: SectionStoreIndex | null): SectionStorePresenceHint | null {
    if (!index) return null;
    const targets = Object.entries(index.targets)
        .filter(([, entry]) => entry.digests.length > 0)
        .map(([key]) => key);
    return targets.length > 0 ? { accountId: index.accountId, targets } : null;
}

onBrowserRecordsCleared(() => {
    presenceHintsByServer.clear();
    if (typeof localStorage === 'undefined' || usesVolatileBrowserStorage()) return;
    try {
        for (let i = localStorage.length - 1; i >= 0; i -= 1) {
            const key = localStorage.key(i);
            if (key?.startsWith(HINT_PREFIX)) localStorage.removeItem(key);
        }
    } catch { /* Advisory hint only. */ }
});

function enqueue<T>(serverId: string, operation: () => Promise<T>): Promise<T> {
    const run = (queues.get(serverId) ?? Promise.resolve()).then(operation, operation);
    const settled = run.then(() => undefined, () => undefined);
    queues.set(serverId, settled);
    void settled.then(() => { if (queues.get(serverId) === settled) queues.delete(serverId); });
    return run;
}

async function readIndex(serverId: string): Promise<SectionStoreIndex | null> {
    return parseJson(await readBrowserRecord(indexKey(serverId)), IndexSchema);
}

export function openDaemonProjectionSectionStore(scope: ServerAccountScope, targetKey: string): DaemonProjectionSectionStore | null {
    if (!hasDeviceStore()) return null;
    const { serverId, accountId } = scope;
    return Object.freeze({
        hasStoredBodies: () => {
            const hint = readPresenceHint(serverId);
            return hint?.accountId === accountId && hint.targets.includes(targetKey);
        },
        read: (digests) => enqueue(serverId, async () => {
            const keys = digests.map(digest => bodyKey(serverId, accountId, digest));
            const records = await readBrowserRecords([indexKey(serverId), ...keys]);
            const index = parseJson(records.get(indexKey(serverId)), IndexSchema);
            writePresenceHint(serverId, presenceHintFromIndex(index));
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
                    if (!hasMissingFetched && previous.stored.every(digest => referenced.has(digest))) {
                        writePresenceHint(serverId, presenceHintFromIndex(previous));
                        return;
                    }
                }
            }
            const nextIndex = await updateBrowserRecords([indexKey(serverId)], current => {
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
                const committed: SectionStoreIndex = { v: 1, accountId, targets, stored: [...stored] };
                const nextIndexRaw = JSON.stringify(committed);
                if (values.size > 0 || nextIndexRaw !== currentIndexRaw) {
                    values.set(indexKey(serverId), nextIndexRaw);
                }
                return { values, result: committed };
            });
            writePresenceHint(serverId, presenceHintFromIndex(nextIndex));
        }).catch(() => reportFailure('retain')),
    });
}

/** Signing out forgets this Account's stored sections on its Home. */
export function forgetDaemonProjectionSectionStore(scope: ServerAccountScope): Promise<void> {
    if (!hasDeviceStore()) return Promise.resolve();
    const { serverId, accountId } = scope;
    if (readPresenceHint(serverId)?.accountId === accountId) {
        writePresenceHint(serverId, null);
    }
    return enqueue(serverId, async () => {
        const previous = await readIndex(serverId);
        if (previous?.accountId !== accountId) return;
        await updateBrowserRecords([indexKey(serverId)], current => {
            const index = parseJson(current.get(indexKey(serverId)), IndexSchema);
            if (index?.accountId !== accountId) return { values: new Map(), result: undefined };
            const keys = index.stored.map(digest => bodyKey(serverId, accountId, digest));
            return { values: new Map([indexKey(serverId), ...keys].map(key => [key, undefined])), result: undefined };
        });
        if (readPresenceHint(serverId)?.accountId === accountId) {
            writePresenceHint(serverId, null);
        }
    }).catch(() => reportFailure('forget'));
}
