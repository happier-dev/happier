import { forEachJsonSchemaChild, type JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';

const NEEDS_JSON_ESCAPE_RE = /["\\\u0000-\u001f\ud800-\udfff]/;

/** ECMA-262 QuoteJSONString without invoking JSON.stringify per node/key. */
function encodeJsonString(value: string): string {
    if (!NEEDS_JSON_ESCAPE_RE.test(value)) return `"${value}"`;
    let out = '"';
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code === 0x22) out += '\\"';
        else if (code === 0x5c) out += '\\\\';
        else if (code === 0x08) out += '\\b';
        else if (code === 0x0c) out += '\\f';
        else if (code === 0x0a) out += '\\n';
        else if (code === 0x0d) out += '\\r';
        else if (code === 0x09) out += '\\t';
        else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, '0')}`;
        else if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                out += value[i]! + value[i + 1]!;
                i += 1;
            } else {
                out += `\\u${code.toString(16)}`;
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            out += `\\u${code.toString(16)}`;
        } else {
            out += value[i]!;
        }
    }
    return `${out}"`;
}

// Smallest possible extracted ref `{"$ref":"#/$defs/tool0"}` = 9 + 15 = 24 bytes;
// smallest definition overhead `name.length + 4` = 5 + 4 = 9 bytes.
const MIN_EXTRACTED_REF_BYTES = 24;
const MIN_EXTRACTED_DEF_OVERHEAD = 9;

/** Bottom-up O(N) memoized JSON serializer matching JSON.stringify semantics. */
function buildJsonNodeKeys(root: unknown): Map<object, string> {
    const keys = new Map<object, string>();
    const serialize = (value: unknown): string => {
        if (value === null) return 'null';
        switch (typeof value) {
            case 'string': return encodeJsonString(value);
            case 'number': return Number.isFinite(value) ? String(value) : 'null';
            case 'boolean': return value ? 'true' : 'false';
            case 'object': {
                const cached = keys.get(value);
                if (cached !== undefined) return cached;
                if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
                    const converted = serialize((value as { toJSON(): unknown }).toJSON());
                    keys.set(value, converted);
                    return converted;
                }
                if (Array.isArray(value)) {
                    let out = '[';
                    for (let i = 0; i < value.length; i += 1) {
                        if (i > 0) out += ',';
                        out += serialize(value[i]);
                    }
                    out += ']';
                    keys.set(value, out);
                    return out;
                }
                const record = value as Record<string, unknown>;
                let out = '{';
                let first = true;
                const propNames = Object.keys(record);
                for (let i = 0; i < propNames.length; i += 1) {
                    const prop = propNames[i]!;
                    const entry = record[prop];
                    if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue;
                    if (!first) out += ',';
                    first = false;
                    out += `${encodeJsonString(prop)}:${serialize(entry)}`;
                }
                out += '}';
                keys.set(value, out);
                return out;
            }
            default: return 'null';
        }
    };
    serialize(root);
    return keys;
}

/** Lossless wire compaction: share repeated inline grammar within this document. */
export function compactToolJsonSchema(schema: JsonSchemaObject): JsonSchemaObject {
    // Pass 1 runs read-only directly on `schema`, avoiding JSON.stringify + JSON.parse
    // cloning entirely for schemas with zero extractable repeated subtrees, and reusing
    // the exact Pass 1 keys and protected set for copy-on-write extraction when compacting.
    const nodeKeys = buildJsonNodeKeys(schema);
    const counts = new Map<string, number>();
    const protectedNodes = new Set<unknown>();
    let scoped = false;
    const walk = (value: unknown, visit: (node: Record<string, unknown>) => void): void => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const node = value as Record<string, unknown>;
        visit(node);
        forEachJsonSchemaChild(node, child => walk(child, visit));
    };
    walk(schema, node => {
        if (node.$id !== undefined || node.$anchor !== undefined || node.$dynamicRef !== undefined) scoped = true;
        const key = nodeKeys.get(node)!;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        // Keep every ancestor of an existing reference target at its original
        // pointer, so compaction cannot invalidate references into that subtree.
        if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
            let target: unknown = schema;
            for (const part of node.$ref.slice(2).split('/')) {
                protectedNodes.add(target);
                target = target && typeof target === 'object'
                    ? Reflect.get(target, part.replace(/~1/g, '/').replace(/~0/g, '~')) : undefined;
            }
            protectedNodes.add(target);
        }
    });
    // Relative references beneath an authored resource identity have their own
    // scope; retain those documents verbatim rather than moving their schemas.
    if (scoped) return schema;
    let hasExtractableCandidate = false;
    for (const [key, count] of counts) {
        if (count >= 2 && (count - 1) * key.length > count * MIN_EXTRACTED_REF_BYTES + MIN_EXTRACTED_DEF_OVERHEAD) {
            hasExtractableCandidate = true;
            break;
        }
    }
    if (!hasExtractableCandidate) return schema;

    const existingDefs = (schema.$defs && typeof schema.$defs === 'object' && !Array.isArray(schema.$defs))
        ? schema.$defs as Record<string, unknown>
        : undefined;
    const definitions: Record<string, unknown> = {};
    const shared = new Map<string, string>();
    let index = 0;

    const SCHEMA_MAP_KEYS = ['properties', 'patternProperties', 'dependentSchemas', 'definitions', '$defs'] as const;
    const SCHEMA_SINGLE_KEYS = [
        'items', 'additionalItems', 'additionalProperties', 'propertyNames',
        'not', 'contains', 'if', 'then', 'else', 'unevaluatedProperties', 'unevaluatedItems',
    ] as const;
    const SCHEMA_ARRAY_KEYS = ['anyOf', 'oneOf', 'allOf', 'items', 'prefixItems'] as const;

    const rewriteChildren = (node: Record<string, unknown>): Record<string, unknown> => {
        let out: Record<string, unknown> | null = null;
        for (let i = 0; i < SCHEMA_MAP_KEYS.length; i += 1) {
            const key = SCHEMA_MAP_KEYS[i]!;
            const entries = node[key];
            if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
            const rec = entries as Record<string, unknown>;
            let nextRec: Record<string, unknown> | null = null;
            const entryKeys = Object.keys(rec);
            for (let j = 0; j < entryKeys.length; j += 1) {
                const name = entryKeys[j]!;
                const child = rec[name];
                if (!child || typeof child !== 'object' || Array.isArray(child)) continue;
                const mapped = rewrite(child as Record<string, unknown>);
                if (mapped !== child) {
                    nextRec ??= { ...rec };
                    nextRec[name] = mapped;
                }
            }
            if (nextRec !== null) {
                out ??= { ...node };
                out[key] = nextRec;
            }
        }
        for (let i = 0; i < SCHEMA_SINGLE_KEYS.length; i += 1) {
            const key = SCHEMA_SINGLE_KEYS[i]!;
            const child = node[key];
            if (!child || typeof child !== 'object' || Array.isArray(child)) continue;
            const mapped = rewrite(child as Record<string, unknown>);
            if (mapped !== child) {
                out ??= { ...node };
                out[key] = mapped;
            }
        }
        for (let i = 0; i < SCHEMA_ARRAY_KEYS.length; i += 1) {
            const key = SCHEMA_ARRAY_KEYS[i]!;
            const arr = node[key];
            if (!Array.isArray(arr)) continue;
            let nextArr: unknown[] | null = null;
            for (let j = 0; j < arr.length; j += 1) {
                const child = arr[j];
                if (!child || typeof child !== 'object' || Array.isArray(child)) continue;
                const mapped = rewrite(child as Record<string, unknown>);
                if (mapped !== child) {
                    nextArr ??= arr.slice();
                    nextArr[j] = mapped;
                }
            }
            if (nextArr !== null) {
                out ??= { ...node };
                out[key] = nextArr;
            }
        }
        return out ?? node;
    };

    const rewrite = (node: Record<string, unknown>): Record<string, unknown> => {
        const key = nodeKeys.get(node)!;
        const count = counts.get(key) ?? 0;
        let name = `tool${index}`;
        while (existingDefs && Object.hasOwn(existingDefs, name)) name = `tool${++index}`;
        const ref = shared.get(key) ?? `#/$defs/${name}`;
        // `{"$ref":"..."}` = 9 wrapper chars (`{"$ref":` + `}`) + encoded ref string length.
        const refBytes = 9 + encodeJsonString(ref).length;
        if (node !== schema && !protectedNodes.has(node)
            && (count - 1) * key.length > count * refBytes + name.length + 4) {
            if (!shared.has(key)) {
                shared.set(key, ref);
                index++;
                const rewrittenDef = rewriteChildren(node);
                definitions[name] = rewrittenDef === node ? { ...node } : rewrittenDef;
            }
            return { $ref: ref };
        }
        return rewriteChildren(node);
    };

    const rewrittenRoot = rewrite(schema as Record<string, unknown>);
    if (Object.keys(definitions).length === 0) return schema;
    const document: Record<string, unknown> = {
        ...rewrittenRoot,
        $defs: { ...existingDefs, ...definitions },
    };
    const originalJson = nodeKeys.get(schema)!;
    return JSON.stringify(document).length < originalJson.length ? document : schema;
}
