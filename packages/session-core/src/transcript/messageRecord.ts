import type {Message} from '../messages/messageTypes.js';

// Compressed 32-way hash array mapped trie behind the existing enumerable Record interface.
// Point lookups traverse 1-2 indexed array slots instead of 7 fixed-depth Maps; point updates
// path-copy only the 1-3 affected 32-slot branches, never the transcript or old snapshots.
// 32-bit hash collisions retain exact string keys in a leaf collision node; no row can be lost.
type LeafNode = {readonly kind: 0; readonly hash: number; readonly key: string; readonly value: Message};
type CollisionNode = {readonly kind: 1; readonly hash: number; readonly rows: ReadonlyMap<string, Message>};
type BranchNode = {readonly kind: 2; readonly children: readonly (TrieNode | undefined)[]};
type TrieNode = LeafNode | CollisionNode | BranchNode;
type Key = {value: string; previous: Key | null};
type Snapshot = {root: TrieNode | undefined; keys: Key | null};
const snapshots = new WeakMap<object, Snapshot>();

function hash(key: string): number {
    let value = 2166136261;
    for (let index = 0; index < key.length; index++) value = Math.imul(value ^ key.charCodeAt(index), 16777619);
    return value >>> 0;
}

function read(root: TrieNode | undefined, key: string): Message | undefined {
    if (root === undefined) return undefined;
    if (root.kind === 0) return root.key === key ? root.value : undefined;
    const code = hash(key);
    let node: TrieNode | undefined = root;
    let shift = 0;
    while (node !== undefined) {
        if (node.kind === 2) {
            node = node.children[(code >>> shift) & 31];
            shift += 5;
        } else if (node.kind === 0) {
            return node.hash === code && node.key === key ? node.value : undefined;
        } else {
            return node.hash === code ? node.rows.get(key) : undefined;
        }
    }
    return undefined;
}

function splitNodes(
    existing: LeafNode | CollisionNode,
    code: number,
    shift: number,
    key: string,
    value: Message,
): BranchNode {
    const existingSlot = (existing.hash >>> shift) & 31;
    const nextSlot = (code >>> shift) & 31;
    const children = new Array<TrieNode | undefined>(32);
    if (existingSlot === nextSlot) {
        children[existingSlot] = splitNodes(existing, code, shift + 5, key, value);
    } else {
        children[existingSlot] = existing;
        children[nextSlot] = {kind: 0, hash: code, key, value};
    }
    return {kind: 2, children};
}

function writeNode(
    node: TrieNode | undefined,
    code: number,
    shift: number,
    key: string,
    value: Message,
): TrieNode {
    if (node === undefined) return {kind: 0, hash: code, key, value};
    if (node.kind === 2) {
        const slot = (code >>> shift) & 31;
        const previousChild = node.children[slot];
        const nextChild = writeNode(previousChild, code, shift + 5, key, value);
        if (nextChild === previousChild) return node;
        const nextChildren = node.children.slice();
        nextChildren[slot] = nextChild;
        return {kind: 2, children: nextChildren};
    }
    if (node.kind === 0) {
        if (node.hash === code) {
            if (node.key === key) return node.value === value ? node : {kind: 0, hash: code, key, value};
            return {kind: 1, hash: code, rows: new Map<string, Message>([[node.key, node.value], [key, value]])};
        }
        return splitNodes(node, code, shift, key, value);
    }
    if (node.hash === code) {
        if (node.rows.get(key) === value) return node;
        return {kind: 1, hash: code, rows: new Map(node.rows).set(key, value)};
    }
    return splitNodes(node, code, shift, key, value);
}

function write(root: TrieNode | undefined, key: string, value: Message): TrieNode {
    return writeNode(root, hash(key), 0, key, value);
}

function removeNode(node: TrieNode | undefined, code: number, shift: number, key: string): TrieNode | undefined {
    if (!node) return;
    if (node.kind === 0) return node.key === key ? undefined : node;
    if (node.kind === 1) {
        if (node.hash !== code || !node.rows.has(key)) return node;
        const rows = new Map(node.rows);
        rows.delete(key);
        return rows.size > 0 ? {kind: 1, hash: code, rows} : undefined;
    }
    const slot = (code >>> shift) & 31;
    const previous = node.children[slot];
    const next = removeNode(previous, code, shift + 5, key);
    if (next === previous) return node;
    const children = node.children.slice();
    children[slot] = next;
    return children.some(Boolean) ? {kind: 2, children} : undefined;
}

function record(snapshot: Snapshot): Record<string, Message> {
    const target: Record<string, Message> = {};
    const result = new Proxy(target, {
        get: (target, key, receiver) => typeof key === 'string'
            ? read(snapshot.root, key) ?? Reflect.get(target, key, receiver) : Reflect.get(target, key, receiver),
        has: (target, key) => typeof key === 'string' && read(snapshot.root, key) !== undefined || Reflect.has(target, key),
        ownKeys: () => {
            const keys: string[] = [];
            for (let key = snapshot.keys; key; key = key.previous) keys.push(key.value);
            // Ordinary Record enumeration puts array-index keys first.
            return keys.reverse().sort((left, right) => {
                const a = String(Number(left) >>> 0) === left && left !== '4294967295';
                const b = String(Number(right) >>> 0) === right && right !== '4294967295';
                return a && b ? Number(left) - Number(right) : a ? -1 : b ? 1 : 0;
            });
        },
        getOwnPropertyDescriptor: (_target, key) => {
            const value = typeof key === 'string' ? read(snapshot.root, key) : undefined;
            return value === undefined ? undefined : {value, enumerable: true, configurable: true, writable: false};
        },
        set: () => false,
        defineProperty: () => false,
        deleteProperty: () => false,
        preventExtensions: () => false,
    });
    snapshots.set(result, snapshot);
    return result;
}

/** Plain inputs are adopted once; subsequent updates path-copy changed rows.
 * Enumeration/serialization explicitly materializes keys, but point updates do not. */
export function patchMessageRecord(previous: Record<string, Message>, changed: readonly Message[], removed?: ReadonlySet<string>): Record<string, Message> {
    if (!removed?.size && !changed.some(message => previous[message.id] !== message)) return previous;
    let snapshot = snapshots.get(previous);
    if (!snapshot) {
        snapshot = {root: undefined, keys: null};
        for (const key of Object.keys(previous)) {
            snapshot.root = write(snapshot.root, key, previous[key]!);
            snapshot.keys = {value: key, previous: snapshot.keys};
        }
    }
    let root = snapshot.root;
    let keys = snapshot.keys;
    if (removed?.size) {
        const retained: string[] = [];
        for (let key = keys; key; key = key.previous) {
            if (!removed.has(key.value)) retained.push(key.value);
        }
        keys = null;
        for (const value of retained.reverse()) keys = {value, previous: keys};
        for (const key of removed) root = removeNode(root, hash(key), 0, key);
    }
    for (const message of changed) {
        const old = read(root, message.id);
        if (old === message) continue;
        if (!old) keys = {value: message.id, previous: keys};
        root = write(root, message.id, message);
    }
    return root === snapshot.root ? previous : record({root, keys});
}
