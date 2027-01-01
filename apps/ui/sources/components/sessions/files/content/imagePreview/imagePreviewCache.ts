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
        cacheSizeBytes?: number | null;
        cleanup?: (() => void | Promise<void>) | null;
    }>
    // `failedOnConnection` is the connection a read failed on: a newer one may read it again.
    // It is absent when reading again cannot help.
    | Readonly<{ status: 'error'; error: string; failedOnConnection?: number | null }>;

type ImagePreviewReadResult =
    | Extract<ImagePreviewCacheValue, { status: 'loaded' }>
    | Readonly<{ status: 'error'; error: string; retryOnReconnect: boolean }>;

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
    private readonly pending = new Map<string, { controller: AbortController; connectedAt: number | null }>();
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
        connectedAt: number | null,
        read: (signal: AbortSignal) => Promise<ImagePreviewReadResult>,
    ): void {
        const cached = this.get(key);
        if (cached && (cached.status === 'loaded' || cached.failedOnConnection === undefined
            || cached.failedOnConnection === connectedAt)) return;

        const storageKey = this.toStorageKey(key);
        const pending = this.pending.get(storageKey);
        if (pending) {
            if (connectedAt !== null && (pending.connectedAt === null || connectedAt > pending.connectedAt)) {
                pending.connectedAt = connectedAt;
            }
            return;
        }
        const controller = new AbortController();
        const fill = { controller, connectedAt };
        this.pending.set(storageKey, fill);
        void (async () => {
            try {
                while (!controller.signal.aborted) {
                    const startedOnConnection = fill.connectedAt;
                    const value = await read(controller.signal);
                    if (controller.signal.aborted) {
                        this.cleanupValue(value);
                        return;
                    }
                    if (value.status === 'error' && value.retryOnReconnect) {
                        // A read can report the outage after the next connection is already live.
                        if (fill.connectedAt !== startedOnConnection) continue;
                        this.set(key, { status: 'error', error: value.error, failedOnConnection: startedOnConnection });
                    } else {
                        this.set(key, value);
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
