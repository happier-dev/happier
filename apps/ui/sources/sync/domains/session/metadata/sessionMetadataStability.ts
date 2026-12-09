const METADATA_TIMESTAMP_ONLY_KEYS = new Set([
    'readStateV1',
]);

const METADATA_NESTED_FRESHNESS_RECORD_KEYS = new Set([
    'summary',
    'acpSessionModesV1',
    'sessionModesV1',
    'sessionModesV2',
    'acpSessionModelsV1',
    'sessionModelsV1',
    'sessionAppliedModelV1',
    'acpConfigOptionsV1',
    'sessionConfigOptionsV1',
    'acpConfiguredBackendV1',
]);

const UPDATED_AT_KEY = new Set(['updatedAt']);

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function omitRecordKeys(value: unknown, keysToOmit: ReadonlySet<string>): unknown {
    if (!isRecord(value)) return value;
    const next: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
        if (keysToOmit.has(key)) continue;
        next[key] = value[key];
    }
    return next;
}

export function buildSessionMetadataStabilitySignatureValue(
    metadata: object | null | undefined,
): unknown {
    if (!metadata) return null;
    const record = metadata as Record<string, unknown>;
    const next: Record<string, unknown> = {};

    for (const key of Object.keys(record)) {
        if (METADATA_TIMESTAMP_ONLY_KEYS.has(key)) {
            continue;
        }
        const value = record[key];
        next[key] = METADATA_NESTED_FRESHNESS_RECORD_KEYS.has(key)
            ? omitRecordKeys(value, UPDATED_AT_KEY)
            : value;
    }

    return next;
}

function isSortedAscending(keys: readonly string[]): boolean {
    for (let i = 1; i < keys.length; i += 1) {
        if (keys[i - 1]! > keys[i]!) return false;
    }
    return true;
}

function serializeStableJsonValue(value: unknown, ancestors: Set<object> | null): string | undefined {
    if (value === null) return 'null';
    const type = typeof value;
    if (type === 'string') return JSON.stringify(value);
    if (type === 'number') return Number.isFinite(value as number) ? String(value) : 'null';
    if (type === 'boolean') return value ? 'true' : 'false';
    if (type === 'undefined' || type === 'function' || type === 'symbol') return undefined;
    if (type === 'bigint') {
        throw new TypeError('Do not know how to serialize a BigInt');
    }

    const obj = value as Record<string, unknown>;
    if (typeof (obj as { toJSON?: unknown }).toJSON === 'function') {
        const replaced = (obj as { toJSON: () => unknown }).toJSON();
        if (replaced !== value) {
            return serializeStableJsonValue(replaced, ancestors);
        }
    }

    if (ancestors?.has(obj)) {
        throw new TypeError('Converting circular structure to JSON');
    }

    if (Array.isArray(obj)) {
        const len = obj.length;
        if (len === 0) return '[]';
        const seen = ancestors ?? new Set<object>();
        seen.add(obj);
        let out = '[';
        try {
            for (let i = 0; i < len; i += 1) {
                if (i > 0) out += ',';
                const serialized = serializeStableJsonValue(obj[i], seen);
                out += serialized === undefined ? 'null' : serialized;
            }
        } finally {
            seen.delete(obj);
        }
        return `${out}]`;
    }

    const keys = Object.keys(obj);
    const len = keys.length;
    if (len === 0) return '{}';
    if (len > 1 && !isSortedAscending(keys)) {
        keys.sort();
    }
    const seen = ancestors ?? new Set<object>();
    seen.add(obj);
    let out = '{';
    let wroteAny = false;
    try {
        for (let i = 0; i < len; i += 1) {
            const key = keys[i]!;
            const serialized = serializeStableJsonValue(obj[key], seen);
            if (serialized === undefined) continue;
            if (wroteAny) out += ',';
            out += `${JSON.stringify(key)}:${serialized}`;
            wroteAny = true;
        }
    } finally {
        seen.delete(obj);
    }
    return `${out}}`;
}

export function buildStableJsonSignature(value: unknown): string {
    try {
        return serializeStableJsonValue(value ?? null, null) ?? 'null';
    } catch {
        return String(value);
    }
}

export function buildSessionMetadataStabilitySignature(metadata: object | null | undefined): string {
    return buildStableJsonSignature(buildSessionMetadataStabilitySignatureValue(metadata));
}
