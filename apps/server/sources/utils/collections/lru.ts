class Node<T> {
    constructor(
        public value: T,
        public prev: Node<T> | null = null,
        public next: Node<T> | null = null
    ) {}
}

export class LRUSet<T> {
    private readonly maxSize: number;
    private readonly map: Map<T, Node<T>>;
    private head: Node<T> | null = null;
    private tail: Node<T> | null = null;

    constructor(maxSize: number) {
        if (maxSize <= 0) {
            throw new Error('LRUSet maxSize must be greater than 0');
        }
        this.maxSize = maxSize;
        this.map = new Map();
    }

    private moveToFront(node: Node<T>): void {
        if (node === this.head) return;

        // Remove from current position
        if (node.prev) node.prev.next = node.next;
        if (node.next) node.next.prev = node.prev;
        if (node === this.tail) this.tail = node.prev;

        // Move to front
        node.prev = null;
        node.next = this.head;
        if (this.head) this.head.prev = node;
        this.head = node;
        if (!this.tail) this.tail = node;
    }

    add(value: T): void {
        const existingNode = this.map.get(value);
        
        if (existingNode) {
            // Move to front (most recently used)
            if (existingNode !== this.head) this.moveToFront(existingNode);
            return;
        }

        // Create new node
        const newNode = new Node(value);
        this.map.set(value, newNode);

        // Add to front
        newNode.next = this.head;
        if (this.head) this.head.prev = newNode;
        this.head = newNode;
        if (!this.tail) this.tail = newNode;

        // Remove LRU if over capacity
        if (this.map.size > this.maxSize) {
            if (this.tail) {
                this.map.delete(this.tail.value);
                this.tail = this.tail.prev;
                if (this.tail) this.tail.next = null;
            }
        }
    }

    has(value: T): boolean {
        const node = this.map.get(value);
        if (node) {
            if (node !== this.head) this.moveToFront(node);
            return true;
        }
        return false;
    }

    delete(value: T): boolean {
        const node = this.map.get(value);
        if (!node) return false;

        // Remove from linked list
        if (node.prev) node.prev.next = node.next;
        if (node.next) node.next.prev = node.prev;
        if (node === this.head) this.head = node.next;
        if (node === this.tail) this.tail = node.prev;

        return this.map.delete(value);
    }

    clear(): void {
        this.map.clear();
        this.head = null;
        this.tail = null;
    }

    get size(): number {
        return this.map.size;
    }

    *values(): IterableIterator<T> {
        let current = this.head;
        while (current) {
            yield current.value;
            current = current.next;
        }
    }

    toArray(): T[] {
        return Array.from(this.values());
    }
}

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
    }

    private unlink(node: TtlNode<K, V>): void {
        const prev = node.prev;
        const next = node.next;
        if (prev !== null) prev.next = next;
        else this.head = next;
        if (next !== null) next.prev = prev;
        else this.tail = prev;
        node.prev = null;
        node.next = null;
    }

    private insertAtHead(node: TtlNode<K, V>): void {
        node.prev = null;
        node.next = this.head;
        if (this.head !== null) this.head.prev = node;
        else this.tail = node;
        this.head = node;
    }

    private moveToHead(node: TtlNode<K, V>): void {
        if (node === this.head) return;
        const prev = node.prev;
        const next = node.next;
        if (prev !== null) prev.next = next;
        if (next !== null) next.prev = prev;
        else this.tail = prev;
        node.prev = null;
        node.next = this.head;
        if (this.head !== null) this.head.prev = node;
        else this.tail = node;
        this.head = node;
    }

    delete(key: K): boolean {
        const node = this.map.get(key);
        if (!node) return false;
        this.unlink(node);
        return this.map.delete(key);
    }

    private pruneExpiredWithNow(nowMs: number): void {
        if (this.ttlMs === null || this.tail === null) {
            return;
        }
        const cutoffMs = nowMs - this.ttlMs;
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
        } else {
            this.head = null;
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
        if (this.map.size === 0) return undefined;
        const ttlMs = this.ttlMs;
        if (ttlMs === null) {
            const node = this.map.get(key);
            if (!node) return undefined;
            if (node !== this.head) this.moveToHead(node);
            return node.value;
        }
        const nowMs = this.customNow === null ? Date.now() : this.customNow();
        const tail = this.tail;
        if (tail !== null && tail.lastAccessedAt <= nowMs - ttlMs) {
            this.pruneExpiredWithNow(nowMs);
        }
        const node = this.map.get(key);
        if (!node) return undefined;
        // Refresh LRU position + idle TTL window without hash-table delete/reinsert churn.
        node.lastAccessedAt = nowMs;
        if (node !== this.head) this.moveToHead(node);
        return node.value;
    }

    set(key: K, value: V): void {
        const nowMs = this.customNow === null ? Date.now() : this.customNow();
        const ttlMs = this.ttlMs;
        if (ttlMs !== null && this.tail !== null && this.tail.lastAccessedAt <= nowMs - ttlMs) {
            this.pruneExpiredWithNow(nowMs);
        }
        const existing = this.map.get(key);
        if (existing !== undefined) {
            existing.value = value;
            existing.lastAccessedAt = nowMs;
            if (existing !== this.head) this.moveToHead(existing);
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
