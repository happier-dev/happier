import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

/**
 * The one structural-sharing owner: reconcile an incoming value against the one already published so
 * every unchanged fact, entry and array keeps its previous identity.
 *
 * Equality is JSON-shaped and key-order insensitive; an undefined member equals an omitted member
 * (transport drops it). Only plain objects and arrays are walked. Any other object (Map, Date, class
 * instance) is an opaque leaf that is retained only by identity, and own symbol members ride on the
 * incoming object untouched. Retained values are never frozen; `retainKeyedRows` publishes a frozen array unless the
 * caller's contract is a mutable one.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Identity-bound sidecars are not JSON fields, but must travel with their incoming row. */
function isSidecarKey(value: object, key: PropertyKey): boolean {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && (typeof key === 'symbol' || !descriptor.enumerable);
}

function sameOwnPropertyDescriptor(left: PropertyDescriptor | undefined, right: PropertyDescriptor | undefined): boolean {
    if (left === undefined || right === undefined) return left === right;
    if (left.enumerable !== right.enumerable || left.configurable !== right.configurable) return false;
    if ('value' in left || 'value' in right) {
        return 'value' in left && 'value' in right
            && Object.is(left.value, right.value)
            && left.writable === right.writable;
    }
    return left.get === right.get && left.set === right.set;
}

function hasSidecarKeys(value: object, enumerableKeyCount: number): boolean {
    return Object.getOwnPropertyNames(value).length !== enumerableKeyCount
        || Object.getOwnPropertySymbols(value).length !== 0;
}

/**
 * Structural JSON reconciliation can rebuild a plain record. Preserve its
 * non-JSON identity basis and treat a changed basis as a real row change so
 * an exact recipient projection never remains attached to an older snapshot.
 */
function retainIncomingSidecars(previous: object, next: object, members: object | null): boolean {
    const nextSidecars = Reflect.ownKeys(next).filter(key => isSidecarKey(next, key));
    const nextSidecarSet = nextSidecars.length > 0 ? new Set(nextSidecars) : null;
    let samePrevious = true;
    for (const key of nextSidecars) {
        const descriptor = Object.getOwnPropertyDescriptor(next, key)!;
        if (members) Object.defineProperty(members, key, descriptor);
        if (!sameOwnPropertyDescriptor(Object.getOwnPropertyDescriptor(previous, key), descriptor)) samePrevious = false;
    }
    for (const key of Reflect.ownKeys(previous)) {
        if (isSidecarKey(previous, key) && (!nextSidecarSet || !nextSidecarSet.has(key))) {
            samePrevious = false;
        }
    }
    return samePrevious;
}

/**
 * Returns `previous` when `next` carries the same value, otherwise `next` with each equal nested
 * array, record and member replaced by its previous identity (at the deepest equal level).
 * `freeze` freezes every container this call rebuilds, for callers whose published values are immutable.
 */
export function retainDeep<T>(previous: T | undefined, next: T, options?: Readonly<{ freeze: true }>): T {
    if (previous === next) return next;
    if (Array.isArray(previous) && Array.isArray(next)) {
        const previousLength = previous.length;
        const nextLength = next.length;
        if (previousLength === 0 && nextLength === 0) return previous as T;
        if (previousLength === nextLength) {
            let identical = true;
            for (let i = 0; i < nextLength; i += 1) {
                if (!Object.is(previous[i], next[i])) {
                    identical = false;
                    break;
                }
            }
            if (identical) return previous as T;
        }
        // Items a caller already reconciled by key stay as they are; only an unmatched item is
        // compared with the previous item at its own position, and only if that one is not reused.
        // Primitive items never reconcile deeply, so only build identity Sets when object entries exist.
        let hasObjectEntry = false;
        if (previousLength > 0 && nextLength > 0) {
            for (let i = 0; i < nextLength; i += 1) {
                const item = next[i];
                if (item !== null && typeof item === 'object') { hasObjectEntry = true; break; }
            }
        }
        const previousItems = hasObjectEntry ? new Set<unknown>(previous) : null;
        const nextItems = hasObjectEntry ? new Set<unknown>(next) : null;
        let samePrevious = previousLength === nextLength;
        let sameNext = true;
        let items: unknown[] | null = null;
        for (let index = 0; index < nextLength; index += 1) {
            const item: unknown = next[index];
            const counterpart: unknown = previous[index];
            const retained = (previousItems !== null && (previousItems.has(item) || nextItems!.has(counterpart)))
                ? item
                : retainDeep(counterpart, item, options);
            if (retained !== counterpart) samePrevious = false;
            if (retained !== item) {
                sameNext = false;
                if (items === null) {
                    items = next.slice();
                }
                items[index] = retained;
            } else if (items !== null) {
                items[index] = retained;
            }
        }
        if (samePrevious) return previous as T;
        if (sameNext) return next;
        const result = items ?? next.slice();
        return (options ? Object.freeze(result) : result) as T;
    }
    if (!isPlainRecord(previous) || !isPlainRecord(next)) return next;
    const keys = Object.keys(next);
    const prevKeys = Object.keys(previous);
    const previousKeyCount = prevKeys.length;
    let definedPrevious = 0;
    for (let i = 0; i < previousKeyCount; i += 1) {
        if (previous[prevKeys[i]!] !== undefined) definedPrevious += 1;
    }
    let definedNext = 0;
    for (let i = 0; i < keys.length; i += 1) {
        if (next[keys[i]!] !== undefined) definedNext += 1;
    }
    let samePrevious = definedNext === definedPrevious;
    let sameNext = true;
    let members: Record<string, unknown> | null = null;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const prevValue = previous[key];
        const nextValue = next[key];
        const retained = retainDeep(prevValue, nextValue, options);
        if (retained !== prevValue) samePrevious = false;
        if (retained !== nextValue) {
            sameNext = false;
            if (members === null) {
                members = { ...next };
            }
            members[key] = retained;
        } else if (members !== null) {
            members[key] = retained;
        }
    }
    if (hasSidecarKeys(previous, previousKeyCount) || hasSidecarKeys(next, keys.length)) {
        if (!retainIncomingSidecars(previous, next, members)) samePrevious = false;
    }
    if (samePrevious) return previous as T;
    if (sameNext) return next;
    const result = members!;
    return (options ? Object.freeze(result) : result) as T;
}

/** Equal complete JSON projections, regardless of object member order. */
export function areSnapshotProjectionsEquivalent(previous: unknown, incoming: unknown): boolean {
    return sameStrictJsonValue(previous, incoming, { omitUndefinedObjectMembers: true });
}

/**
 * Whole-value retention for values that are identity-bound (they carry a proof or sidecar keyed by
 * object identity): `previous` when equal, otherwise `next` untouched, never a rebuilt hybrid.
 */
export function retainIfEqual<T>(previous: T | undefined, next: T): T {
    return previous !== undefined && areSnapshotProjectionsEquivalent(previous, next) ? previous : next;
}

/**
 * `previous` when `next` is a flat record whose own members are all identical to it, otherwise `next`.
 * For a published bundle of already-stable members (a context value or model) where deep equality
 * would be wrong because members are functions or identity-bound objects.
 */
export function retainShallow<T extends object>(previous: T | undefined, next: T): T {
    if (previous === undefined || previous === next) return next;
    const keys = Object.keys(next) as Array<keyof T>;
    if (keys.length !== Object.keys(previous).length) return next;
    return keys.every(key => Object.is(previous[key], next[key])) ? previous : next;
}

/**
 * Reuse admitted rows by domain identity, and the array itself when its ordered contents did not
 * change. Rows are reconciled deeply, so a changed row still shares its unchanged members.
 */
export function retainKeyedRows<TRow>(
    previous: TRow[] | null | undefined,
    incoming: TRow[],
    keyOf: (row: TRow) => string,
    options: Readonly<{ freeze: false }>,
): TRow[];
export function retainKeyedRows<TRow>(
    previous: readonly TRow[] | null | undefined,
    incoming: readonly TRow[],
    keyOf: (row: TRow) => string,
    options?: Readonly<{ freeze: false }>,
): readonly TRow[];
export function retainKeyedRows<TRow>(
    previous: readonly TRow[] | null | undefined,
    incoming: readonly TRow[],
    keyOf: (row: TRow) => string,
    options?: Readonly<{ freeze: false }>,
): readonly TRow[] {
    const shouldFreeze = options?.freeze !== false;
    if (!previous) return shouldFreeze ? Object.freeze([...incoming]) : incoming;
    const prevLen = previous.length;
    const incLen = incoming.length;
    let changed = prevLen !== incLen;
    let previousByKey: Map<string, TRow> | null = null;
    let rows: TRow[] | null = null;
    for (let index = 0; index < incLen; index += 1) {
        const row = incoming[index]!;
        const rowKey = keyOf(row);
        let existing: TRow | undefined;
        if (previousByKey === null) {
            const prevAtIndex = index < prevLen ? previous[index] : undefined;
            if (prevAtIndex !== undefined && keyOf(prevAtIndex) === rowKey) {
                existing = prevAtIndex;
            } else {
                previousByKey = new Map<string, TRow>();
                for (let j = 0; j < prevLen; j += 1) {
                    const prevRow = previous[j]!;
                    previousByKey.set(keyOf(prevRow), prevRow);
                }
                existing = previousByKey.get(rowKey);
            }
        } else {
            existing = previousByKey.get(rowKey);
        }
        const retained = existing === undefined ? row : retainDeep(existing, row);
        if (retained !== previous[index]) {
            changed = true;
            if (rows === null) {
                rows = new Array<TRow>(incLen);
                for (let k = 0; k < index; k += 1) rows[k] = previous[k]!;
            }
            rows[index] = retained;
        } else if (rows !== null) {
            rows[index] = retained;
        }
    }
    if (!changed) return previous;
    if (rows === null) {
        rows = previous.slice(0, incLen);
    }
    return shouldFreeze ? Object.freeze(rows) : rows;
}
