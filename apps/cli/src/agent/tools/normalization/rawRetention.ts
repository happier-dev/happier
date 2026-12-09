import { truncateDeep } from '../redaction/redact';

type UnknownRecord = Record<string, unknown>;
const represented = Symbol('represented');
const DEFAULT_MAX_STRING = 2_000;
const DEFAULT_MAX_ARRAY = 50;
const DEFAULT_MAX_OBJECT_KEYS = 200;
const DEFAULT_MAX_DEPTH = 6;
const PRIMITIVE_STRING_CANONICAL_SLOTS = ['value', 'stdout', 'message', 'text', 'content', 'output'] as const;

function hasOwn(value: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(value, key);
}

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function truncateStringDefault(value: string): string {
    if (value.length <= DEFAULT_MAX_STRING) return value;
    return `${value.slice(0, DEFAULT_MAX_STRING)}…(truncated ${value.length - DEFAULT_MAX_STRING} chars)`;
}

function inspectRecordKeyLimit(record: UnknownRecord): Readonly<{
    truncatedCount: number;
    allowedKeys: Set<string> | null;
}> {
    let count = 0;
    for (const key in record) {
        if (!hasOwn(record, key)) continue;
        count += 1;
        if (count > DEFAULT_MAX_OBJECT_KEYS) {
            const keys = Object.keys(record);
            return {
                truncatedCount: keys.length - DEFAULT_MAX_OBJECT_KEYS,
                allowedKeys: new Set(keys.slice(0, DEFAULT_MAX_OBJECT_KEYS)),
            };
        }
    }
    return { truncatedCount: 0, allowedKeys: null };
}

function boundedStringsEqual(raw: string, canonical: string): boolean {
    if (raw === canonical) return true;
    if (raw.length <= DEFAULT_MAX_STRING && canonical.length <= DEFAULT_MAX_STRING) return false;
    return truncateStringDefault(raw) === truncateStringDefault(canonical);
}

function boundedValuesEqual(raw: unknown, canonical: unknown, depth: number): boolean {
    if (depth > DEFAULT_MAX_DEPTH) return true;
    if (Object.is(raw, canonical)) return true;

    if (typeof raw === 'string' && typeof canonical === 'string') {
        return boundedStringsEqual(raw, canonical);
    }

    if (typeof raw !== 'object' || raw === null || typeof canonical !== 'object' || canonical === null) {
        return false;
    }

    const rawIsArray = Array.isArray(raw);
    if (rawIsArray !== Array.isArray(canonical)) return false;

    if (rawIsArray) {
        const left = raw as readonly unknown[];
        const right = canonical as readonly unknown[];
        if (left.length !== right.length) return false;
        const limit = left.length <= DEFAULT_MAX_ARRAY ? left.length : DEFAULT_MAX_ARRAY;
        for (let i = 0; i < limit; i += 1) {
            if (!boundedValuesEqual(left[i], right[i], depth + 1)) return false;
        }
        return true;
    }

    const leftRecord = raw as UnknownRecord;
    const rightRecord = canonical as UnknownRecord;
    const leftInfo = inspectRecordKeyLimit(leftRecord);
    const rightInfo = inspectRecordKeyLimit(rightRecord);
    if (leftInfo.truncatedCount !== rightInfo.truncatedCount) return false;

    let leftKept = 0;
    let rightKept = 0;
    for (const key in rightRecord) {
        if (!hasOwn(rightRecord, key)) continue;
        if (rightInfo.allowedKeys !== null && !rightInfo.allowedKeys.has(key)) continue;
        if (rightInfo.truncatedCount > 0 && key === '_truncatedKeys') continue;
        rightKept += 1;
    }

    for (const key in leftRecord) {
        if (!hasOwn(leftRecord, key)) continue;
        if (leftInfo.allowedKeys !== null && !leftInfo.allowedKeys.has(key)) continue;
        if (leftInfo.truncatedCount > 0 && key === '_truncatedKeys') continue;
        leftKept += 1;
        const rightHasKey = rightInfo.allowedKeys !== null
            ? rightInfo.allowedKeys.has(key)
            : hasOwn(rightRecord, key);
        if (!rightHasKey) return false;
        if (!boundedValuesEqual(leftRecord[key], rightRecord[key], depth + 1)) return false;
    }
    return leftKept === rightKept;
}

function remainingRawAgainstCanonicalDirect(
    rawValue: unknown,
    canonicalValue: unknown,
    depth: number,
): unknown | typeof represented {
    if (depth > DEFAULT_MAX_DEPTH) {
        return represented;
    }

    if (typeof rawValue === 'string') {
        if (typeof canonicalValue === 'string' && boundedStringsEqual(rawValue, canonicalValue)) {
            return represented;
        }
        return truncateStringDefault(rawValue);
    }

    if (typeof rawValue !== 'object' || rawValue === null) {
        if (Object.is(rawValue, canonicalValue)) return represented;
        return rawValue;
    }

    if (Object.is(rawValue, canonicalValue)) {
        return represented;
    }

    const rawRecord = asRecord(rawValue);
    const canonicalRecord = asRecord(canonicalValue);
    if (rawRecord && canonicalRecord) {
        const canonicalInfo = inspectRecordKeyLimit(canonicalRecord);
        const { truncatedCount: canonicalTruncatedCount, allowedKeys: allowedCanonicalKeys } = canonicalInfo;

        let remaining: UnknownRecord | null = null;
        let seenRawKeys = 0;
        let rawTotalKeys = 0;
        let rawHasTruncatedKeysProp = false;
        let rawTruncatedKeysPropValue: unknown;

        for (const key in rawRecord) {
            if (!hasOwn(rawRecord, key)) continue;
            rawTotalKeys += 1;
            if (seenRawKeys >= DEFAULT_MAX_OBJECT_KEYS) continue;
            seenRawKeys += 1;
            if (key === '_truncatedKeys') {
                rawHasTruncatedKeysProp = true;
                rawTruncatedKeysPropValue = rawRecord[key];
                continue;
            }
            const value = rawRecord[key];
            let residual: unknown | typeof represented;
            if (allowedCanonicalKeys !== null) {
                residual = allowedCanonicalKeys.has(key)
                    ? remainingRawAgainstCanonicalDirect(value, canonicalRecord[key], depth + 1)
                    : truncateDeep(value, undefined, depth + 1);
            } else if (hasOwn(canonicalRecord, key)) {
                residual = remainingRawAgainstCanonicalDirect(value, canonicalRecord[key], depth + 1);
            } else {
                residual = truncateDeep(value, undefined, depth + 1);
            }
            if (residual !== represented) {
                if (remaining === null) remaining = {};
                remaining[key] = residual;
            }
        }

        const rawTruncatedCount = rawTotalKeys > DEFAULT_MAX_OBJECT_KEYS
            ? rawTotalKeys - DEFAULT_MAX_OBJECT_KEYS
            : 0;
        if (rawTruncatedCount > 0 || rawHasTruncatedKeysProp) {
            const effectiveValue = rawTruncatedCount > 0 ? rawTruncatedCount : rawTruncatedKeysPropValue;
            let residual: unknown | typeof represented;
            if (canonicalTruncatedCount > 0) {
                residual = Object.is(effectiveValue, canonicalTruncatedCount)
                    ? represented
                    : (rawTruncatedCount > 0 ? rawTruncatedCount : truncateDeep(effectiveValue, undefined, depth + 1));
            } else if (allowedCanonicalKeys !== null) {
                residual = allowedCanonicalKeys.has('_truncatedKeys')
                    ? remainingRawAgainstCanonicalDirect(effectiveValue, canonicalRecord._truncatedKeys, depth + 1)
                    : (rawTruncatedCount > 0 ? rawTruncatedCount : truncateDeep(effectiveValue, undefined, depth + 1));
            } else if (hasOwn(canonicalRecord, '_truncatedKeys')) {
                residual = remainingRawAgainstCanonicalDirect(effectiveValue, canonicalRecord._truncatedKeys, depth + 1);
            } else {
                residual = rawTruncatedCount > 0 ? rawTruncatedCount : truncateDeep(effectiveValue, undefined, depth + 1);
            }
            if (residual !== represented) {
                if (remaining === null) remaining = {};
                remaining._truncatedKeys = residual;
            }
        }

        return remaining !== null ? remaining : represented;
    }

    if (boundedValuesEqual(rawValue, canonicalValue, depth)) {
        return represented;
    }
    return truncateDeep(rawValue, undefined, depth);
}

function matchesPrimitiveCanonicalSlot(canonical: UnknownRecord, raw: unknown): boolean {
    const { allowedKeys } = inspectRecordKeyLimit(canonical);
    const hasCanonicalSlot = (key: string): boolean => (
        allowedKeys !== null ? allowedKeys.has(key) : hasOwn(canonical, key)
    );

    if (typeof raw === 'string') {
        for (const slotKey of PRIMITIVE_STRING_CANONICAL_SLOTS) {
            if (!hasCanonicalSlot(slotKey)) continue;
            const candidate = canonical[slotKey];
            if (typeof candidate === 'string' && boundedStringsEqual(raw, candidate)) {
                return true;
            }
        }
        if (hasCanonicalSlot('file')) {
            const fileRecord = asRecord(canonical.file);
            if (fileRecord) {
                const { allowedKeys: fileAllowedKeys } = inspectRecordKeyLimit(fileRecord);
                const hasContent = fileAllowedKeys !== null
                    ? fileAllowedKeys.has('content')
                    : hasOwn(fileRecord, 'content');
                if (hasContent && typeof fileRecord.content === 'string' && boundedStringsEqual(raw, fileRecord.content)) {
                    return true;
                }
            }
        }
        return false;
    }

    if (!hasCanonicalSlot('value')) return false;
    return boundedValuesEqual(raw, canonical.value, 1);
}

/** Keep only raw facts absent from the canonical shape, under the existing raw bounds. */
export function withUnrepresentedRaw(canonical: UnknownRecord, raw: unknown): UnknownRecord {
    if (!asRecord(raw)) {
        // Primitive results have no field identity. Only these canonical output slots
        // represent their value; equal values in unrelated metadata do not.
        if (matchesPrimitiveCanonicalSlot(canonical, raw)) {
            return canonical;
        }
        return { ...canonical, _raw: typeof raw === 'string' ? truncateStringDefault(raw) : truncateDeep(raw) };
    }

    const residual = remainingRawAgainstCanonicalDirect(raw, canonical, 0);
    return residual === represented ? canonical : { ...canonical, _raw: residual };
}
