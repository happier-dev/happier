import { MachineMetadata } from '../domains/state/storageTypes';
import { AgentState, Metadata } from '@happier-dev/session-core/state';
import { DecryptedMessage } from '../domains/state/storageTypes';
import { loadSyncTuning } from '../runtime/syncTuning';

interface CacheEntry<T> {
    data: T;
    accessTime: number;
}

type MessageCacheEntry = CacheEntry<DecryptedMessage> & {
    fingerprint: string;
    sessionId: string | null;
    bytes: number;
};

/**
 * One current entry per Machine or Session, holding its version. A newer version replaces it; an
 * older one never does, so a stale read cannot displace what current readers use. The bound is
 * the set of subjects the Encryption owner retains: it clears a subject when it releases it
 * (`clearMachineCache` / `clearSessionCache`) and everything on Account change (`clearAll`).
 * A writer minting versions for one subject stays at one entry.
 *
 * This replaced 500/1000-entry LRU caps keyed by `id:version`: a 665-Machine fleet read in order
 * evicted every Machine just before its next read (0% hit on every pass, Lane 12 F24).
 */
class SubjectVersionCache<T, K = undefined> {
    private readonly entries = new Map<string, { version: number; key: K; data: T }>();

    get(subjectId: string, version: number, key?: K): { data: T } | null {
        const entry = this.entries.get(subjectId);
        return entry && entry.version === version && entry.key === key ? { data: entry.data } : null;
    }

    set(subjectId: string, version: number, data: T, key?: K): void {
        const entry = this.entries.get(subjectId);
        if (entry && entry.version > version) return;
        this.entries.set(subjectId, { version, key: key as K, data });
    }

    delete(subjectId: string): void {
        this.entries.delete(subjectId);
    }

    clear(): void {
        this.entries.clear();
    }

    get size(): number {
        return this.entries.size;
    }
}

export type EncryptionCacheOptions = Readonly<{
    maxMessageBytes?: number;
}>;

/**
 * In-memory cache for decrypted session data to avoid expensive re-decryption
 * Uses sessionId + version as keys for agent state and metadata
 * Uses messageId + ciphertext fingerprint for messages (streaming can reuse ids)
 */
export class EncryptionCache {
    private agentStateCache = new SubjectVersionCache<AgentState>();
    private metadataCache = new SubjectVersionCache<Metadata>();
    /** Raw layout-aware metadata payloads, matched on the exact ciphertext as well as the version. */
    private metadataPayloadCache = new SubjectVersionCache<unknown, string>();
    private messageCache = new Map<string, MessageCacheEntry>();
    private messageIdsBySessionId = new Map<string, Set<string>>();
    private machineMetadataCache = new SubjectVersionCache<MachineMetadata>();
    private daemonStateCache = new SubjectVersionCache<any>();
    private messageBytes = 0;
    /**
     * Recency ticket. `Date.now()` cannot order a batch: hundreds of decrypted messages
     * land inside one millisecond, every entry ties, and "least recently used" collapses
     * into "whatever iterated first" — which is how a warm re-open evicted the very
     * messages it had just cached. A counter is exact, monotonic, and costs nothing.
     */
    private accessTicket = 0;

    /**
     * Messages have NO entry cap. `maxMessageBytes` already bounds the resource that
     * matters, and a 1000-entry cap fired an order of magnitude earlier — so a single
     * ordinary transcript evicted every other session's decrypted content and re-opening
     * any of them paid full decryption again. The versioned caches hold one entry per
     * subject (`SubjectVersionCache`), so they need no cap either.
     */
    private readonly maxMessageBytes: number;

    constructor(options: EncryptionCacheOptions = {}) {
        const configuredBudget = options.maxMessageBytes ?? loadSyncTuning().encryptionCacheMessageByteBudget;
        this.maxMessageBytes = Math.max(1, Math.trunc(configuredBudget));
    }

    /**
     * Get cached agent state for a session
     */
    getCachedAgentState(sessionId: string, version: number): AgentState | null {
        return this.agentStateCache.get(sessionId, version)?.data ?? null;
    }

    /**
     * Cache agent state for a session
     */
    setCachedAgentState(sessionId: string, version: number, data: AgentState): void {
        this.agentStateCache.set(sessionId, version, data);
    }

    /**
     * Get cached metadata for a session
     */
    getCachedMetadata(sessionId: string, version: number): Metadata | null {
        return this.metadataCache.get(sessionId, version)?.data ?? null;
    }

    /**
     * Cache metadata for a session
     */
    setCachedMetadata(sessionId: string, version: number, data: Metadata): void {
        this.metadataCache.set(sessionId, version, data);
    }

    /** A decrypted layout-aware metadata payload, only for this exact version and ciphertext. */
    getCachedMetadataPayload(sessionId: string, version: number, encrypted: string): { payload: unknown } | null {
        const entry = this.metadataPayloadCache.get(sessionId, version, encrypted);
        return entry ? { payload: entry.data } : null;
    }

    setCachedMetadataPayload(sessionId: string, version: number, encrypted: string, payload: unknown): void {
        this.metadataPayloadCache.set(sessionId, version, payload, encrypted);
    }

    /**
     * Get cached decrypted message. A row another Session opened is a miss: only this Session's key proves it belongs here.
     */
    getCachedMessage(messageId: string, fingerprint: string, sessionId: string | null): DecryptedMessage | null {
        const entry = this.messageCache.get(messageId);
        if (entry) {
            if (entry.fingerprint !== fingerprint || entry.sessionId !== normalizeSessionCacheId(sessionId)) {
                return null;
            }
            this.touch(this.messageCache, messageId, entry);
            return entry.data;
        }
        return null;
    }

    /**
     * Cache decrypted message
     */
    setCachedMessage(
        messageId: string,
        data: DecryptedMessage,
        fingerprint: string,
        sessionId?: string | null,
        estimatedBytes?: number,
    ): void {
        const previous = this.messageCache.get(messageId);
        if (previous) {
            this.messageBytes -= previous.bytes;
            if (previous.sessionId) {
                this.unlinkMessageFromSessionIndex(previous.sessionId, messageId);
            }
        }
        const bytes = typeof estimatedBytes === 'number' && Number.isFinite(estimatedBytes) && estimatedBytes > 0
            ? Math.trunc(estimatedBytes)
            : estimateDecryptedMessageBytes(data, messageId, fingerprint);
        const normalizedSessionId = normalizeSessionCacheId(sessionId);
        this.messageCache.delete(messageId);
        this.messageCache.set(messageId, {
            data,
            accessTime: ++this.accessTicket,
            fingerprint,
            sessionId: normalizedSessionId,
            bytes,
        });
        if (normalizedSessionId) {
            let ids = this.messageIdsBySessionId.get(normalizedSessionId);
            if (!ids) {
                ids = new Set<string>();
                this.messageIdsBySessionId.set(normalizedSessionId, ids);
            }
            ids.add(messageId);
        }
        this.messageBytes += bytes;
        
        // Bounded by bytes only — see `maxMessageBytes`.
        this.evictOldestMessagesToByteBudget();
    }

    /**
     * Get cached machine metadata
     */
    getCachedMachineMetadata(machineId: string, version: number): MachineMetadata | null {
        return this.machineMetadataCache.get(machineId, version)?.data ?? null;
    }

    /**
     * Cache machine metadata
     */
    setCachedMachineMetadata(machineId: string, version: number, data: MachineMetadata): void {
        this.machineMetadataCache.set(machineId, version, data);
    }

    /**
     * Get cached daemon state
     */
    getCachedDaemonState(machineId: string, version: number): any | undefined {
        const entry = this.daemonStateCache.get(machineId, version);
        return entry ? entry.data : undefined;
    }

    /**
     * Cache daemon state (including null values)
     */
    setCachedDaemonState(machineId: string, version: number, data: any): void {
        this.daemonStateCache.set(machineId, version, data);
    }

    /**
     * Clear all cache entries for a specific machine
     */
    clearMachineCache(machineId: string): void {
        this.machineMetadataCache.delete(machineId);
        this.daemonStateCache.delete(machineId);
    }

    /**
     * Clear all cache entries for a specific session
     */
    clearSessionCache(sessionId: string): void {
        this.agentStateCache.delete(sessionId);
        this.metadataCache.delete(sessionId);
        this.metadataPayloadCache.delete(sessionId);

        // Decrypted message objects can be large and are tied to the transcript
        // owner that materialized them, so session release must drop them too.
        const sessionMessageIds = this.messageIdsBySessionId.get(sessionId);
        if (sessionMessageIds) {
            this.messageIdsBySessionId.delete(sessionId);
            for (const key of sessionMessageIds) {
                const entry = this.messageCache.get(key);
                if (entry) {
                    this.messageCache.delete(key);
                    this.messageBytes -= entry.bytes;
                }
            }
        }
        this.messageBytes = Math.max(0, this.messageBytes);
    }

    /**
     * Clear all cached data
     */
    clearAll(): void {
        this.agentStateCache.clear();
        this.metadataCache.clear();
        this.metadataPayloadCache.clear();
        this.messageCache.clear();
        this.messageIdsBySessionId.clear();
        this.messageBytes = 0;
        this.machineMetadataCache.clear();
        this.daemonStateCache.clear();
    }

    /**
     * Get cache statistics for debugging
     */
    getStats() {
        return {
            agentStates: this.agentStateCache.size,
            metadata: this.metadataCache.size,
            metadataPayloads: this.metadataPayloadCache.size,
            messages: this.messageCache.size,
            messageBytes: this.messageBytes,
            machineMetadata: this.machineMetadataCache.size,
            daemonStates: this.daemonStateCache.size,
            totalEntries: this.agentStateCache.size + this.metadataCache.size + this.metadataPayloadCache.size
                + this.messageCache.size + this.machineMetadataCache.size + this.daemonStateCache.size
        };
    }

    /**
     * Marks an entry as most-recently-used. Re-inserting moves it to the END of the Map,
     * so insertion order and LRU order are the same thing and the least-recently-used
     * entry is always simply the first — no scan to find it.
     */
    private touch<TEntry extends { accessTime: number }>(
        cache: Map<string, TEntry>,
        key: string,
        entry: TEntry,
    ): void {
        entry.accessTime = ++this.accessTicket;
        cache.delete(key);
        cache.set(key, entry);
    }

    /**
     * Sheds to the byte budget in one pass.
     *
     * This used to call `evictOldestMessage(size - 1)` in a loop, and each of those ran a
     * full O(size) scan to find its victim — quadratic in the number of entries displaced,
     * exactly when a large transcript is streaming in. Insertion order is LRU order now,
     * so the victim is the first key and each eviction is O(1).
     */
    private unlinkMessageFromSessionIndex(sessionId: string, messageId: string): void {
        const ids = this.messageIdsBySessionId.get(sessionId);
        if (!ids) return;
        ids.delete(messageId);
        if (ids.size === 0) {
            this.messageIdsBySessionId.delete(sessionId);
        }
    }

    private evictOldestMessagesToByteBudget(): void {
        while (this.messageBytes > this.maxMessageBytes && this.messageCache.size > 1) {
            const oldestKey = this.messageCache.keys().next().value;
            if (oldestKey === undefined) return;
            const evicted = this.messageCache.get(oldestKey);
            this.messageCache.delete(oldestKey);
            if (evicted) {
                if (evicted.sessionId) {
                    this.unlinkMessageFromSessionIndex(evicted.sessionId, oldestKey);
                }
                this.messageBytes = Math.max(0, this.messageBytes - evicted.bytes);
            }
        }
    }
}

function normalizeSessionCacheId(sessionId: string | null | undefined): string | null {
    const normalized = String(sessionId ?? '').trim();
    return normalized || null;
}

const ENTRY_WRAPPER_BYTES = 64;
const STRING_HEADER_BYTES = 24;
const OBJECT_HEADER_BYTES = 32;
const ARRAY_HEADER_BYTES = 32;
const PROPERTY_SLOT_BYTES = 16;
const ELEMENT_SLOT_BYTES = 8;
const PRIMITIVE_SLOT_BYTES = 8;
const BIGINT_BYTES = 24;
const DATE_BYTES = 32;
const ARRAY_BUFFER_HEADER_BYTES = 32;
const TYPED_ARRAY_HEADER_BYTES = 48;
const COLLECTION_HEADER_BYTES = 48;
const MAP_ENTRY_SLOT_BYTES = 24;
const SET_ENTRY_SLOT_BYTES = 16;

/**
 * Iterative (no depth cutoff, no recursion stack limit, no `JSON.stringify`) heap-byte
 * estimator for decrypted JS values. Accounts for UTF-16 string storage (2 bytes per code
 * unit + string header), V8/Hermes object/array/property-slot headers, binary buffers,
 * collections, and shared/cyclic references so `maxMessageBytes` reflects real memory.
 */
function estimateValueBytes(root: unknown): number {
    const seen = new Set<object>();
    const stack: unknown[] = [root];
    let totalBytes = 0;

    while (stack.length > 0) {
        const value = stack.pop();
        if (value === null || value === undefined) {
            totalBytes += PRIMITIVE_SLOT_BYTES;
            continue;
        }
        switch (typeof value) {
            case 'string':
                totalBytes += STRING_HEADER_BYTES + value.length * 2;
                break;
            case 'number':
            case 'boolean':
                totalBytes += PRIMITIVE_SLOT_BYTES;
                break;
            case 'bigint':
                totalBytes += BIGINT_BYTES;
                break;
            case 'object': {
                if (seen.has(value)) {
                    totalBytes += ELEMENT_SLOT_BYTES;
                    break;
                }
                seen.add(value);
                if (Array.isArray(value)) {
                    totalBytes += ARRAY_HEADER_BYTES + value.length * ELEMENT_SLOT_BYTES;
                    for (let i = value.length - 1; i >= 0; i -= 1) {
                        stack.push(value[i]);
                    }
                    break;
                }
                if (ArrayBuffer.isView(value)) {
                    totalBytes += TYPED_ARRAY_HEADER_BYTES + value.byteLength;
                    break;
                }
                if (value instanceof ArrayBuffer) {
                    totalBytes += ARRAY_BUFFER_HEADER_BYTES + value.byteLength;
                    break;
                }
                if (value instanceof Date) {
                    totalBytes += DATE_BYTES;
                    break;
                }
                if (value instanceof Map) {
                    totalBytes += COLLECTION_HEADER_BYTES + value.size * MAP_ENTRY_SLOT_BYTES;
                    value.forEach((entryValue, entryKey) => {
                        stack.push(entryValue, entryKey);
                    });
                    break;
                }
                if (value instanceof Set) {
                    totalBytes += COLLECTION_HEADER_BYTES + value.size * SET_ENTRY_SLOT_BYTES;
                    value.forEach((entryValue) => {
                        stack.push(entryValue);
                    });
                    break;
                }
                totalBytes += OBJECT_HEADER_BYTES;
                const record = value as Record<string, unknown>;
                const keys = Object.keys(record);
                for (let i = keys.length - 1; i >= 0; i -= 1) {
                    const key = keys[i]!;
                    const entry = record[key];
                    if (entry === undefined) continue;
                    totalBytes += PROPERTY_SLOT_BYTES + key.length * 2;
                    stack.push(entry);
                }
                break;
            }
            default:
                totalBytes += PRIMITIVE_SLOT_BYTES;
                break;
        }
    }

    return totalBytes;
}

function estimateDecryptedMessageBytes(
    message: DecryptedMessage,
    messageId: string,
    fingerprint: string,
): number {
    const keyOverhead = ENTRY_WRAPPER_BYTES + messageId.length * 2 + fingerprint.length * 2;
    return Math.max(1, keyOverhead + estimateValueBytes(message));
}
