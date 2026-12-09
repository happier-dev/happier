const CIRCULAR_JSON = '"[Circular]"';

function isSortedKeys(keys: readonly string[]): boolean {
    for (let i = 1; i < keys.length; i += 1) {
        if (keys[i - 1]! > keys[i]!) return false;
    }
    return true;
}

function formatStableJson(input: unknown, seen: WeakSet<object> | null): string {
    if (input === null || input === undefined) return 'null';
    const type = typeof input;
    if (type === 'string') return JSON.stringify(input);
    if (type === 'number') return Number.isFinite(input as number) ? String(input) : 'null';
    if (type === 'boolean') return input ? 'true' : 'false';
    if (Array.isArray(input)) {
        const len = input.length;
        if (len === 0) return '[]';
        let out = '[';
        for (let i = 0; i < len; i += 1) {
            if (i > 0) out += ',';
            out += formatStableJson(input[i], seen);
        }
        return out + ']';
    }
    if (type === 'object') {
        const obj = input as Record<string, unknown>;
        const activeSeen = seen ?? new WeakSet<object>();
        if (activeSeen.has(obj)) return CIRCULAR_JSON;
        activeSeen.add(obj);
        const keys = Object.keys(obj);
        const len = keys.length;
        if (len === 0) {
            activeSeen.delete(obj);
            return '{}';
        }
        if (len > 1 && !isSortedKeys(keys)) {
            keys.sort();
        }
        let out = '{';
        for (let i = 0; i < len; i += 1) {
            const k = keys[i]!;
            if (i > 0) out += ',';
            out += `${JSON.stringify(k)}:${formatStableJson(obj[k], activeSeen)}`;
        }
        activeSeen.delete(obj);
        return out + '}';
    }

    // functions/symbols/etc: treat as null for key stability
    return 'null';
}

export function stableJsonStringify(value: unknown): string {
    return formatStableJson(value, null);
}

