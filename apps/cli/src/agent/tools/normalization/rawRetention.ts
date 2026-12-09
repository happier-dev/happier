import { isDeepStrictEqual } from 'node:util';

import { truncateDeep } from '../redaction/redact';

type UnknownRecord = Record<string, unknown>;
const represented = Symbol('represented');
const DEFAULT_MAX_STRING = 2_000;
const DEFAULT_MAX_OBJECT_KEYS = 200;
const DEFAULT_MAX_DEPTH = 6;
const PRIMITIVE_STRING_CANONICAL_SLOTS = ['value', 'stdout', 'message', 'text', 'content', 'output'] as const;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function truncateStringDefault(value: string): string {
    if (value.length <= DEFAULT_MAX_STRING) return value;
    return `${value.slice(0, DEFAULT_MAX_STRING)}…(truncated ${value.length - DEFAULT_MAX_STRING} chars)`;
}

function remainingRawAgainstCanonical(
    boundedRaw: unknown,
    rawCanonical: unknown,
    canonicalDepth: number,
): unknown | typeof represented {
    if (canonicalDepth > DEFAULT_MAX_DEPTH) {
        return boundedRaw === '[truncated depth]' ? represented : boundedRaw;
    }

    if (typeof boundedRaw === 'string' && typeof rawCanonical === 'string') {
        return boundedRaw === truncateStringDefault(rawCanonical) ? represented : boundedRaw;
    }

    if (
        (typeof rawCanonical !== 'object' || rawCanonical === null)
        && (typeof boundedRaw !== 'object' || boundedRaw === null)
    ) {
        return Object.is(boundedRaw, rawCanonical) ? represented : boundedRaw;
    }

    const rawRecord = asRecord(boundedRaw);
    const canonicalRecord = asRecord(rawCanonical);
    if (rawRecord && canonicalRecord) {
        const canonicalKeys = Object.keys(canonicalRecord);
        const truncatedCount = canonicalKeys.length > DEFAULT_MAX_OBJECT_KEYS
            ? canonicalKeys.length - DEFAULT_MAX_OBJECT_KEYS
            : 0;
        const allowedCanonicalKeys = truncatedCount > 0
            ? new Set(canonicalKeys.slice(0, DEFAULT_MAX_OBJECT_KEYS))
            : null;

        let remaining: UnknownRecord | null = null;
        for (const key in rawRecord) {
            if (!Object.prototype.hasOwnProperty.call(rawRecord, key)) continue;
            const value = rawRecord[key];
            let residual: unknown | typeof represented;
            if (truncatedCount > 0 && key === '_truncatedKeys') {
                residual = Object.is(value, truncatedCount) ? represented : value;
            } else if (allowedCanonicalKeys !== null) {
                residual = allowedCanonicalKeys.has(key)
                    ? remainingRawAgainstCanonical(value, canonicalRecord[key], canonicalDepth + 1)
                    : value;
            } else if (Object.prototype.hasOwnProperty.call(canonicalRecord, key)) {
                residual = remainingRawAgainstCanonical(value, canonicalRecord[key], canonicalDepth + 1);
            } else {
                residual = value;
            }
            if (residual !== represented) {
                if (remaining === null) remaining = {};
                remaining[key] = residual;
            }
        }
        return remaining !== null ? remaining : represented;
    }

    const boundedCanonical = truncateDeep(rawCanonical, undefined, canonicalDepth);
    return isDeepStrictEqual(boundedRaw, boundedCanonical) ? represented : boundedRaw;
}

function matchesPrimitiveCanonicalSlot(canonical: UnknownRecord, boundedRaw: unknown): boolean {
    const canonicalKeys = Object.keys(canonical);
    const allowedKeys = canonicalKeys.length > DEFAULT_MAX_OBJECT_KEYS
        ? new Set(canonicalKeys.slice(0, DEFAULT_MAX_OBJECT_KEYS))
        : null;
    const hasCanonicalSlot = (key: string): boolean => (
        allowedKeys !== null ? allowedKeys.has(key) : Object.prototype.hasOwnProperty.call(canonical, key)
    );

    if (typeof boundedRaw === 'string') {
        for (const slotKey of PRIMITIVE_STRING_CANONICAL_SLOTS) {
            if (!hasCanonicalSlot(slotKey)) continue;
            const candidate = canonical[slotKey];
            if (typeof candidate === 'string' && truncateStringDefault(candidate) === boundedRaw) {
                return true;
            }
        }
        if (hasCanonicalSlot('file')) {
            const fileRecord = asRecord(canonical.file);
            if (fileRecord) {
                const fileKeys = Object.keys(fileRecord);
                const hasContent = fileKeys.length > DEFAULT_MAX_OBJECT_KEYS
                    ? fileKeys.slice(0, DEFAULT_MAX_OBJECT_KEYS).includes('content')
                    : Object.prototype.hasOwnProperty.call(fileRecord, 'content');
                if (hasContent && typeof fileRecord.content === 'string' && truncateStringDefault(fileRecord.content) === boundedRaw) {
                    return true;
                }
            }
        }
        return false;
    }

    if (!hasCanonicalSlot('value')) return false;
    const candidate = truncateDeep(canonical.value, undefined, 1);
    return isDeepStrictEqual(candidate, boundedRaw);
}

/** Keep only raw facts absent from the canonical shape, under the existing raw bounds. */
export function withUnrepresentedRaw(canonical: UnknownRecord, raw: unknown): UnknownRecord {
    const boundedRaw = truncateDeep(raw);
    if (!asRecord(boundedRaw)) {
        // Primitive results have no field identity. Only these canonical output slots
        // represent their value; equal values in unrelated metadata do not.
        if (matchesPrimitiveCanonicalSlot(canonical, boundedRaw)) {
            return canonical;
        }
        return { ...canonical, _raw: boundedRaw };
    }

    const residual = remainingRawAgainstCanonical(boundedRaw, canonical, 0);
    return residual === represented ? canonical : { ...canonical, _raw: residual };
}
