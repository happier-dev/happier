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

/** Bottom-up O(N) memoized JSON serializer for a parsed JSON document tree. */
function buildJsonNodeKeys(root: unknown): Map<object, string> {
    const keys = new Map<object, string>();
    const serialize = (value: unknown): string => {
        if (value === null) return 'null';
        switch (typeof value) {
            case 'string': return encodeJsonString(value);
            case 'number': return String(value);
            case 'boolean': return value ? 'true' : 'false';
            case 'object': {
                const cached = keys.get(value);
                if (cached !== undefined) return cached;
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
                for (const prop of Object.keys(record)) {
                    if (!first) out += ',';
                    first = false;
                    out += `${encodeJsonString(prop)}:${serialize(record[prop])}`;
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
    const originalJson = JSON.stringify(schema);
    const document = JSON.parse(originalJson) as Record<string, unknown>;
    const nodeKeys = buildJsonNodeKeys(document);
    const counts = new Map<string, number>();
    const protectedNodes = new Set<unknown>();
    let scoped = false;
    const walk = (value: unknown, visit: (node: Record<string, unknown>) => void): void => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const node = value as Record<string, unknown>;
        visit(node);
        forEachJsonSchemaChild(node, child => walk(child, visit));
    };
    walk(document, node => {
        if (node.$id !== undefined || node.$anchor !== undefined || node.$dynamicRef !== undefined) scoped = true;
        const key = nodeKeys.get(node)!;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        // Keep every ancestor of an existing reference target at its original
        // pointer, so compaction cannot invalidate references into that subtree.
        if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
            let target: unknown = document;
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
    const definitions: Record<string, unknown> = {};
    const shared = new Map<string, string>();
    let index = 0;
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const node = value as Record<string, unknown>;
        // Top-down traversal inspects `node` before any descendant is rewritten, so its Pass 1 key is exact.
        const key = nodeKeys.get(node)!;
        const count = counts.get(key) ?? 0;
        let name = `tool${index}`;
        while (Object.hasOwn((document.$defs as object | undefined) ?? {}, name)) name = `tool${++index}`;
        const ref = shared.get(key) ?? `#/$defs/${name}`;
        // `{"$ref":"..."}` = 9 wrapper chars (`{"$ref":` + `}`) + encoded ref string length.
        const refBytes = 9 + encodeJsonString(ref).length;
        if (node !== document && !protectedNodes.has(node)
            && (count - 1) * key.length > count * refBytes + name.length + 4) {
            if (!shared.has(key)) {
                shared.set(key, ref);
                index++;
                forEachJsonSchemaChild(node, visit);
                definitions[name] = { ...node };
            }
            for (const field of Object.keys(node)) delete node[field];
            node.$ref = ref;
        } else forEachJsonSchemaChild(node, visit);
    };
    visit(document);
    if (Object.keys(definitions).length === 0) return schema;
    document.$defs = { ...(document.$defs as object | undefined), ...definitions };
    return JSON.stringify(document).length < originalJson.length ? document : schema;
}
