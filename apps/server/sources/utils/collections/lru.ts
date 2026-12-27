type NowFn = () => number;

class TtlNode<K, V> {
    constructor(
        public readonly key: K,
        public value: V,
        public lastAccessedAt: number,
        public prev: TtlNode<K, V> | null = null,
        public next: TtlNode<K, V> | null = null,
    ) {}
}

export class LRUTtlMap<K, V> {
    private readonly maxSize: number;
    private readonly ttlMs: number | null;
    private readonly customNow: NowFn | null;
    private readonly map = new Map<K, TtlNode<K, V>>();
    /** Most recently accessed node. */
    private head: TtlNode<K, V> | null = null;
    /** Least recently accessed (oldest) node. */
    private tail: TtlNode<K, V> | null = null;
    /** Precomputed earliest expiry timestamp (tail.lastAccessedAt + ttlMs), or Infinity when empty/no TTL. */
    private nextExpiryAtMs = Number.POSITIVE_INFINITY;

    constructor(options: { maxSize: number; ttlMs?: number | null; now?: NowFn }) {
        const { maxSize, ttlMs, now } = options;
        if (maxSize <= 0) {
            throw new Error("LRUTtlMap maxSize must be greater than 0");
        }
        this.maxSize = maxSize;
        this.ttlMs = typeof ttlMs === "number" && Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : null;
        this.customNow = now ?? null;
    }

    get size(): number {
        return this.map.size;
    }

    clear(): void {
        this.map.clear();
        this.head = null;
        this.tail = null;
        this.nextExpiryAtMs = Number.POSITIVE_INFINITY;
    }

    private refreshNextExpiry(): void {
        const ttlMs = this.ttlMs;
        this.nextExpiryAtMs = ttlMs !== null && this.tail !== null
            ? this.tail.lastAccessedAt + ttlMs
            : Number.POSITIVE_INFINITY;
    }

    private unlink(node: TtlNode<K, V>): void {
        const prev = node.prev;
        const next = node.next;
        if (prev !== null) prev.next = next;
        else this.head = next;
        if (next !== null) next.prev = prev;
        else {
            this.tail = prev;
            this.refreshNextExpiry();
        }
        node.prev = null;
        node.next = null;
    }

    private insertAtHead(node: TtlNode<K, V>): void {
        node.prev = null;
        const oldHead = this.head;
        node.next = oldHead;
        if (oldHead !== null) {
            oldHead.prev = node;
        } else {
            this.tail = node;
            if (this.ttlMs !== null) this.nextExpiryAtMs = node.lastAccessedAt + this.ttlMs;
        }
        this.head = node;
    }

    private moveToHead(node: TtlNode<K, V>): void {
        // Caller guarantees node !== this.head (so prev !== null and head !== null).
        const prev = node.prev!;
        const next = node.next;
        prev.next = next;
        if (next !== null) {
            next.prev = prev;
        } else {
            this.tail = prev;
            if (this.ttlMs !== null) this.nextExpiryAtMs = prev.lastAccessedAt + this.ttlMs;
        }
        const oldHead = this.head!;
        node.prev = null;
        node.next = oldHead;
        oldHead.prev = node;
        this.head = node;
    }

    delete(key: K): boolean {
        const node = this.map.get(key);
        if (!node) return false;
        this.unlink(node);
        return this.map.delete(key);
    }

    private pruneExpiredWithNow(nowMs: number): void {
        const ttlMs = this.ttlMs;
        if (ttlMs === null || this.tail === null) {
            return;
        }
        const cutoffMs = nowMs - ttlMs;
        let current: TtlNode<K, V> | null = this.tail;
        while (current !== null && current.lastAccessedAt <= cutoffMs) {
            const nextOldest: TtlNode<K, V> | null = current.prev;
            this.map.delete(current.key);
            current.prev = null;
            current.next = null;
            current = nextOldest;
        }
        this.tail = current;
        if (current !== null) {
            current.next = null;
            this.nextExpiryAtMs = current.lastAccessedAt + ttlMs;
        } else {
            this.head = null;
            this.nextExpiryAtMs = Number.POSITIVE_INFINITY;
        }
    }

    pruneExpired(): void {
        if (this.ttlMs === null || this.tail === null) return;
        this.pruneExpiredWithNow(this.customNow === null ? Date.now() : this.customNow());
    }

    peekOldestAccessedAt(): number | null {
        return this.tail !== null ? this.tail.lastAccessedAt : null;
    }

    *entries(): IterableIterator<[K, V]> {
        // Yield oldest-to-newest to preserve insertion/access order contract.
        let current = this.tail;
        while (current !== null) {
            yield [current.key, current.value];
            current = current.prev;
        }
    }

    get(key: K): V | undefined {
        if (this.head === null) return undefined;
        const node = this.map.get(key);
        if (node === undefined) return undefined;
        const ttlMs = this.ttlMs;
        if (ttlMs === null) {
            if (node !== this.head) this.moveToHead(node);
            return node.value;
        }
        const nowMs = this.customNow === null ? Date.now() : this.customNow();
        if (nowMs >= this.nextExpiryAtMs) {
            this.pruneExpiredWithNow(nowMs);
            if (this.map.get(key) === undefined) return undefined;
        }
        // Refresh LRU position + idle TTL window without hash-table delete/reinsert churn.
        node.lastAccessedAt = nowMs;
        if (node !== this.head) {
            this.moveToHead(node);
        } else if (node === this.tail) {
            this.nextExpiryAtMs = nowMs + ttlMs;
        }
        return node.value;
    }

    set(key: K, value: V): void {
        const nowMs = this.customNow === null ? Date.now() : this.customNow();
        const ttlMs = this.ttlMs;
        if (ttlMs !== null && nowMs >= this.nextExpiryAtMs) {
            this.pruneExpiredWithNow(nowMs);
        }
        const existing = this.map.get(key);
        if (existing !== undefined) {
            existing.value = value;
            existing.lastAccessedAt = nowMs;
            if (existing !== this.head) {
                this.moveToHead(existing);
            } else if (existing === this.tail && ttlMs !== null) {
                this.nextExpiryAtMs = nowMs + ttlMs;
            }
            return;
        }
        const node = new TtlNode(key, value, nowMs);
        this.map.set(key, node);
        this.insertAtHead(node);
        while (this.map.size > this.maxSize && this.tail !== null) {
            const oldest = this.tail;
            this.unlink(oldest);
            this.map.delete(oldest.key);
        }
    }
}
