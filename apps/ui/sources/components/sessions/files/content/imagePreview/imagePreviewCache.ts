export type ImagePreviewCacheKey = Readonly<{
    sessionId: string;
    signature: string;
    filePath: string;
    transient?: boolean;
}>;

export type ImagePreviewCacheValue =
    | Readonly<{
        status: 'loaded';
        uri: string;
        svgXml?: string | null;
        sizeBytes?: number;
        cacheSizeBytes?: number | null;
        cleanup?: (() => void | Promise<void>) | null;
    }>
    // `failedOnConnection` is the connection a read failed on: a newer one may read it again.
    // A size rejection instead records the budget that rejected it.
    | Readonly<{ status: 'error'; error: string; failedOnConnection?: number | null; rejectedAtMaxBytes?: number }>;

type ImagePreviewReadResult =
    | Extract<ImagePreviewCacheValue, { status: 'loaded' }>
    | Readonly<{ status: 'error'; error: string; reason: 'connection' | 'size_limit' }>;

type PreviewReadLimits = Readonly<{ connectedAt: number | null; maxBytes: number | null }>;

function allowsLargerPreview(current: number | null, previous: number | null): boolean {
    return previous !== null && (current === null || current > previous);
}

function isNewerConnection(current: number | null, previous: number | null): boolean {
    return current !== null && (previous === null || current > previous);
}

export type ImagePreviewCacheEntry = Readonly<{
    value: ImagePreviewCacheValue;
    byteSize: number;
    cachedAtMs: number;
    sessionId: string;
    signature: string;
    filePath: string;
}>;

export type ImagePreviewCacheOptions = Readonly<{
    maxEntries: number;
    maxTotalBytes: number;
    now: () => number;
}>;

export class ImagePreviewCache {
    private readonly entries = new Map<string, ImagePreviewCacheEntry>();
    private readonly readers = new Map<string, Set<() => void>>();
    private readonly pending = new Map<string, { controller: AbortController; limits: PreviewReadLimits }>();
    private totalBytes = 0;
    private maxEntries: number;
    private maxTotalBytes: number;

    constructor(private readonly options: ImagePreviewCacheOptions) {
        this.maxEntries = Number.isFinite(options.maxEntries) ? Math.max(0, options.maxEntries) : 0;
        this.maxTotalBytes = Number.isFinite(options.maxTotalBytes) ? Math.max(0, options.maxTotalBytes) : 0;
    }

    peek(key: ImagePreviewCacheKey): ImagePreviewCacheValue | null {
        return this.entries.get(this.toStorageKey(key))?.value ?? null;
    }

    subscribe(key: ImagePreviewCacheKey, listener: () => void): () => void {
        const storageKey = this.toStorageKey(key);
        const readers = this.readers.get(storageKey) ?? new Set();
        readers.add(listener);
        this.readers.set(storageKey, readers);
        return () => {
            readers.delete(listener);
            if (readers.size > 0) return;
            this.readers.delete(storageKey);
            const pending = this.pending.get(storageKey);
            this.pending.delete(storageKey);
            pending?.controller.abort();
            if (key.transient) this.remove(storageKey);
            this.evictIfNeeded();
        };
    }

    load(
        key: ImagePreviewCacheKey,
        limits: PreviewReadLimits,
        read: (signal: AbortSignal, maxBytes: number | null) => Promise<ImagePreviewReadResult>,
    ): void {
        const storageKey = this.toStorageKey(key);
        const pending = this.pending.get(storageKey);
        if (pending) {
            pending.limits = {
                connectedAt: isNewerConnection(limits.connectedAt, pending.limits.connectedAt)
                    ? limits.connectedAt
                    : pending.limits.connectedAt,
                maxBytes: limits.maxBytes,
            };
            return;
        }
        const cached = this.get(key);
        if (cached?.status === 'loaded') return;
        if (cached?.status === 'error') {
            const retryAfterBudgetIncrease = cached.rejectedAtMaxBytes !== undefined
                && allowsLargerPreview(limits.maxBytes, cached.rejectedAtMaxBytes);
            const retryAfterReconnect = cached.failedOnConnection !== undefined
                && isNewerConnection(limits.connectedAt, cached.failedOnConnection);
            if (!retryAfterBudgetIncrease && !retryAfterReconnect) return;
        }
        const controller = new AbortController();
        const fill = { controller, limits };
        this.pending.set(storageKey, fill);
        void (async () => {
            try {
                while (!controller.signal.aborted) {
                    const started = fill.limits;
                    const value = await read(controller.signal, started.maxBytes);
                    if (controller.signal.aborted) {
                        this.cleanupValue(value);
                        return;
                    }
                    if (value.status === 'loaded') {
                        this.set(key, value);
                    } else if (value.reason === 'size_limit' && started.maxBytes !== null) {
                        if (allowsLargerPreview(fill.limits.maxBytes, started.maxBytes)) continue;
                        this.set(key, { status: 'error', error: value.error, rejectedAtMaxBytes: started.maxBytes });
                    } else {
                        // A read can report the outage after the next connection is already live.
                        if (isNewerConnection(fill.limits.connectedAt, started.connectedAt)) continue;
                        this.set(key, { status: 'error', error: value.error, failedOnConnection: started.connectedAt });
                    }
                    return;
                }
            } finally {
                if (this.pending.get(storageKey) === fill) this.pending.delete(storageKey);
            }
        })();
    }

    get(key: ImagePreviewCacheKey): ImagePreviewCacheValue | null {
        const storageKey = this.toStorageKey(key);
        const existing = this.entries.get(storageKey) ?? null;
        if (!existing) return null;

        // Refresh LRU order by reinserting at the end.
        this.entries.delete(storageKey);
        this.entries.set(storageKey, existing);
        return existing.value;
    }

    setLimits(limits: Readonly<{ maxEntries: number; maxTotalBytes: number }>): void {
        this.maxEntries = Number.isFinite(limits.maxEntries) ? Math.max(0, limits.maxEntries) : 0;
        this.maxTotalBytes = Number.isFinite(limits.maxTotalBytes) ? Math.max(0, limits.maxTotalBytes) : 0;
        this.evictIfNeeded();
    }

    set(key: ImagePreviewCacheKey, value: ImagePreviewCacheValue): void {
        if (!key.sessionId || !key.signature || !key.filePath) return;
        const storageKey = this.toStorageKey(key);

        this.remove(storageKey);

        const byteSize = this.estimateBytes(value);
        const entry: ImagePreviewCacheEntry = {
            value,
            byteSize,
            cachedAtMs: this.options.now(),
            sessionId: key.sessionId,
            signature: key.signature,
            filePath: key.filePath,
        };
        this.entries.set(storageKey, entry);
        this.totalBytes += byteSize;
        this.evictIfNeeded();
        for (const listener of this.readers.get(storageKey) ?? []) listener();
    }

    private remove(storageKey: string): void {
        const entry = this.entries.get(storageKey);
        if (!entry) return;
        this.entries.delete(storageKey);
        this.totalBytes -= entry.byteSize;
        this.cleanupValue(entry.value);
    }

    private estimateBytes(value: ImagePreviewCacheValue): number {
        if (value.status === 'loaded') {
            if (typeof value.cacheSizeBytes === 'number' && Number.isFinite(value.cacheSizeBytes)) {
                return Math.max(0, Math.floor(value.cacheSizeBytes));
            }
            // UTF-16 in JS: approximate 2 bytes per code unit. Good enough for caps.
            const svgBytes = typeof value.svgXml === 'string' ? value.svgXml.length * 2 : 0;
            return Math.max(0, value.uri.length * 2 + svgBytes);
        }
        return Math.max(0, value.error.length * 2);
    }

    private cleanupValue(value: ImagePreviewCacheValue): void {
        if (value.status !== 'loaded' || typeof value.cleanup !== 'function') return;
        void Promise.resolve(value.cleanup()).catch(() => undefined);
    }

    private toStorageKey(key: ImagePreviewCacheKey): string {
        return `${key.sessionId}\u0000${key.signature}\u0000${key.filePath}`;
    }

    private evictIfNeeded(): void {
        const maxEntries = this.maxEntries;
        const maxTotalBytes = this.maxTotalBytes;

        for (const key of this.entries.keys()) {
            if (this.entries.size <= maxEntries && (maxTotalBytes <= 0 || this.totalBytes <= maxTotalBytes)) break;
            if (this.readers.has(key)) continue;
            this.remove(key);
        }
    }
}
