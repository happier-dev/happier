import type { JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { projectActionSchemaForToolAdvertisement } from '@happier-dev/protocol/actions/actionSpecSections';
import { compactToolJsonSchema } from './compactToolJsonSchema';

function asObject(value: unknown): JsonSchemaObject | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as JsonSchemaObject : undefined;
}

function requiredFields(schema: JsonSchemaObject): string[] {
    return Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === 'string') : [];
}

function referencedObject(document: JsonSchemaObject, ref: unknown): JsonSchemaObject | undefined {
    if (ref === '#') return document;
    if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
    let value: unknown = document;
    for (const part of ref.slice(2).split('/')) {
        const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
        if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
        value = Reflect.get(value, key);
    }
    return asObject(value);
}

// 1 = map of subschemas, 2 = single subschema, 3 = array of subschemas, 4 = items (single or tuple array)
const SCHEMA_CHILD_KIND: Readonly<Record<string, 1 | 2 | 3 | 4>> = Object.assign(Object.create(null), {
    properties: 1,
    patternProperties: 1,
    dependentSchemas: 1,
    definitions: 1,
    $defs: 1,
    additionalItems: 2,
    additionalProperties: 2,
    propertyNames: 2,
    not: 2,
    contains: 2,
    if: 2,
    then: 2,
    else: 2,
    unevaluatedProperties: 2,
    unevaluatedItems: 2,
    anyOf: 3,
    oneOf: 3,
    allOf: 3,
    prefixItems: 3,
    items: 4,
});

function visitSchemaMap(raw: unknown, visit: (child: JsonSchemaObject) => void): void {
    const entries = asObject(raw);
    if (!entries) return;
    const entryKeys = Object.keys(entries);
    for (let j = 0; j < entryKeys.length; j += 1) {
        const child = asObject(entries[entryKeys[j]!]);
        if (child) visit(child);
    }
}

/** Zero-allocation own-key traversal over schema children matching canonical map -> single -> array order. */
function forEachSchemaChild(schema: JsonSchemaObject, visit: (child: JsonSchemaObject) => void): void {
    const keys = Object.keys(schema);
    let hasSingleOrArray = false;
    let hasDefs = false;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const kind = SCHEMA_CHILD_KIND[key];
        if (kind === undefined) continue;
        if (kind === 1) {
            if (key === 'definitions' || key === '$defs') {
                hasDefs = true;
            } else {
                visitSchemaMap(schema[key], visit);
            }
        } else {
            hasSingleOrArray = true;
        }
    }
    if (hasDefs) {
        if (schema.definitions !== undefined) visitSchemaMap(schema.definitions, visit);
        if (schema.$defs !== undefined) visitSchemaMap(schema.$defs, visit);
    }
    if (!hasSingleOrArray) return;
    let hasArray = false;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const kind = SCHEMA_CHILD_KIND[key];
        if (kind === 2) {
            const child = asObject(schema[key]);
            if (child) visit(child);
        } else if (kind === 4) {
            const raw = schema[key];
            if (Array.isArray(raw)) hasArray = true;
            else {
                const child = asObject(raw);
                if (child) visit(child);
            }
        } else if (kind === 3) {
            hasArray = true;
        }
    }
    if (!hasArray) return;
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const kind = SCHEMA_CHILD_KIND[key];
        if (kind !== 3 && kind !== 4) continue;
        const raw = schema[key];
        if (!Array.isArray(raw)) continue;
        for (let j = 0; j < raw.length; j += 1) {
            const child = asObject(raw[j]);
            if (child) visit(child);
        }
    }
}

/** Visit schema nodes without interpreting literal const/default/enum data; copy-on-write when unchanged. */
function mapSchemaChildren(schema: JsonSchemaObject, map: (child: JsonSchemaObject) => JsonSchemaObject): JsonSchemaObject {
    let result: Record<string, unknown> | null = null;
    const keys = Object.keys(schema);
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const kind = SCHEMA_CHILD_KIND[key];
        if (kind === undefined) continue;
        const raw = schema[key];
        if (!raw || typeof raw !== 'object') continue;
        if (kind === 1) {
            if (Array.isArray(raw)) continue;
            const entries = raw as Record<string, unknown>;
            let nextEntries: Record<string, unknown> | null = null;
            const entryKeys = Object.keys(entries);
            for (let j = 0; j < entryKeys.length; j += 1) {
                const name = entryKeys[j]!;
                const child = asObject(entries[name]);
                if (!child) continue;
                const mapped = map(child);
                if (mapped !== child) {
                    nextEntries ??= { ...entries };
                    nextEntries[name] = mapped;
                }
            }
            if (nextEntries !== null) {
                result ??= { ...schema };
                result[key] = nextEntries;
            }
        } else if (kind === 2) {
            if (Array.isArray(raw)) continue;
            const child = raw as JsonSchemaObject;
            const mapped = map(child);
            if (mapped !== child) {
                result ??= { ...schema };
                result[key] = mapped;
            }
        } else if (kind === 3 || (kind === 4 && Array.isArray(raw))) {
            if (!Array.isArray(raw)) continue;
            let nextChildren: unknown[] | null = null;
            for (let j = 0; j < raw.length; j += 1) {
                const child = asObject(raw[j]);
                if (!child) continue;
                const mapped = map(child);
                if (mapped !== child) {
                    nextChildren ??= raw.slice();
                    nextChildren[j] = mapped;
                }
            }
            if (nextChildren !== null) {
                result ??= { ...schema };
                result[key] = nextChildren;
            }
        } else {
            const child = raw as JsonSchemaObject;
            const mapped = map(child);
            if (mapped !== child) {
                result ??= { ...schema };
                result[key] = mapped;
            }
        }
    }
    return result ?? schema;
}

function mapMcpJsonSchema(schema: JsonSchemaObject, project: (schema: JsonSchemaObject) => JsonSchemaObject): JsonSchemaObject {
    return mapSchemaChildren(project(schema), child => mapMcpJsonSchema(child, project));
}

interface SchemaFeatureFlags {
    hasTupleItems: boolean;
    hasEnumOrConst: boolean;
    hasRef: boolean;
    hasDefinitionsOrDefs: boolean;
    maxDepth: number;
}

/** Single-pass structural feature probe to skip no-op transform passes on simple schemas. */
function inspectSchemaFeatures(document: JsonSchemaObject): SchemaFeatureFlags {
    const flags: SchemaFeatureFlags = {
        hasTupleItems: false,
        hasEnumOrConst: false,
        hasRef: false,
        hasDefinitionsOrDefs: false,
        maxDepth: 1,
    };
    const visit = (node: JsonSchemaObject, depth: number): void => {
        if (depth > flags.maxDepth) flags.maxDepth = depth;
        if (!flags.hasTupleItems && Array.isArray(node.items)) flags.hasTupleItems = true;
        if (!flags.hasEnumOrConst && (Object.hasOwn(node, 'const') || Array.isArray(node.enum))) flags.hasEnumOrConst = true;
        if (!flags.hasRef && typeof node.$ref === 'string') flags.hasRef = true;
        if (!flags.hasDefinitionsOrDefs && (node.definitions !== undefined || node.$defs !== undefined)) flags.hasDefinitionsOrDefs = true;
        forEachSchemaChild(node, child => visit(child, depth + 1));
    };
    visit(document, 1);
    return flags;
}

/** Cut reference back-edges in discovery only; never impose an input depth limit. */
function projectRecursiveReferences(document: JsonSchemaObject): JsonSchemaObject {
    const active = new Set<JsonSchemaObject>();
    const visited = new Set<JsonSchemaObject>();
    const recursive = new Set<JsonSchemaObject>();
    const visit = (node: JsonSchemaObject): void => {
        if (visited.has(node)) return;
        active.add(node);
        const target = referencedObject(document, node.$ref);
        if (target) {
            if (active.has(target)) recursive.add(node);
            else visit(target);
        }
        forEachSchemaChild(node, visit);
        active.delete(node);
        visited.add(node);
    };
    visit(document);
    if (recursive.size === 0) return document;
    return mapMcpJsonSchema(document, node => {
        if (!recursive.has(node)) return node;
        const { $ref, ...siblings } = node;
        const target = referencedObject(document, $ref)!;
        const readTypes = (schema: JsonSchemaObject): string[] => {
            if (typeof schema.type === 'string') return [schema.type];
            if (Array.isArray(schema.type) && schema.type.every(type => typeof type === 'string')) return schema.type;
            const branches = schema.anyOf ?? schema.oneOf;
            if (!Array.isArray(branches)) return [];
            const types = branches.map(branch => readTypes(asObject(branch) ?? {}));
            return types.every(types => types.length > 0) ? [...new Set(types.flat())] : [];
        };
        const types = readTypes(target);
        return { ...(types.length ? { type: types.length === 1 ? types[0] : types } : {}), ...siblings,
            description: [node.description,
                'Recursive value: discover the full input shape with action_spec_get; the server validates every nested value.',
            ].filter(Boolean).join(' ') };
    });
}

/** Rewrite schema references without interpreting literal const/default/enum data. */
export function rewriteMcpJsonSchemaReferences(schema: JsonSchemaObject, rewrite: (ref: string) => string): JsonSchemaObject {
    return mapMcpJsonSchema(schema, node => {
        if (typeof node.$ref !== 'string') return node;
        const nextRef = rewrite(node.$ref);
        return nextRef === node.$ref ? node : { ...node, $ref: nextRef };
    });
}

/** xAI accepts object/boolean items, not draft-7 positional tuples.
 * Discovery advertises the union; the original parser owns positional validation.
 */
function projectProviderTupleItems(document: JsonSchemaObject): JsonSchemaObject {
    const rewritten = rewriteMcpJsonSchemaReferences(document, ref => {
        if (!ref.startsWith('#/')) return ref;
        const parts = ref.slice(2).split('/');
        const projected: string[] = [];
        let value: unknown = document;
        for (const [index, part] of parts.entries()) {
            if (Array.isArray(value) && parts[index - 1] === 'items') projected.push('anyOf');
            const tuple = asObject(value);
            if (part === 'additionalItems' && Array.isArray(tuple?.items)) {
                projected.push('items', 'anyOf', String(tuple.items.length));
            } else projected.push(part);
            value = value !== null && typeof value === 'object'
                ? Reflect.get(value, part.replace(/~1/g, '/').replace(/~0/g, '~')) : undefined;
        }
        return `#/${projected.join('/')}`;
    });
    return mapMcpJsonSchema(rewritten, schema => {
        if (!Array.isArray(schema.items)) return schema;
        const { items, additionalItems, ...rest } = schema;
        return { ...rest, items: { anyOf: [...items, additionalItems ?? {}] } };
    });
}

function projectProviderEnum(schema: JsonSchemaObject): JsonSchemaObject {
    // Gemini function declarations accept only string enum values. Adapters
    // also turn const into enum, so omit non-string constraints in discovery
    // while retaining their types and the original validator at dispatch.
    // https://googleapis.github.io/js-genai/release_docs/interfaces/types.Schema.html
    if (Object.hasOwn(schema, 'const') && typeof schema.const !== 'string') {
        const { const: literal, ...rest } = schema;
        schema = typeof literal === 'boolean'
            ? { ...rest, description: [rest.description, `When supplied, must be ${literal}.`].filter(Boolean).join(' ') }
            : rest;
    }
    const values = schema.enum;
    if (!Array.isArray(values)) return schema;
    let totalLen = 0;
    for (let i = 0; i < values.length; i += 1) {
        const item = values[i];
        if (typeof item !== 'string') {
            const { enum: _enum, ...rest } = schema;
            return rest;
        }
        totalLen += item.length;
    }
    // OpenAI/Meta strict tool schemas constrain large string enums at 250
    // values / 15,000 combined characters. Happier advertises an enum only
    // within BOTH thresholds; the original Action/plugin parser stays strict.
    // https://developers.openai.com/api/docs/guides/structured-outputs#limitations-on-enum-size
    if (values.length <= 250 && totalLen <= 15_000) return schema;
    const { enum: _enum, ...rest } = schema;
    return { ...rest, type: 'string', description: [schema.description,
        'Discover valid identifiers with action_spec_search; the server validates the selected value.',
    ].filter(Boolean).join(' ') };
}

/** Meta limits expanded discovery schemas to ten levels, even in non-strict mode.
 * Shared subtrees use their deepest advertised placement, retaining compact refs.
 * https://dev.meta.ai/docs/structured-output
 */
function projectSchemaDepth(document: JsonSchemaObject): JsonSchemaObject {
    const levels = new Map<JsonSchemaObject, number>();
    const opaque = new Set<JsonSchemaObject>();
    const visit = (node: JsonSchemaObject, level: number): void => {
        if ((levels.get(node) ?? 0) >= level) return;
        levels.set(node, level);
        // The canonical Zod exporter expands type arrays into anyOf branches.
        if (level === 10 && Array.isArray(node.type)) opaque.add(node);
        const target = referencedObject(document, node.$ref);
        if (target) visit(target, level);
        forEachSchemaChild(node, child => {
            if (level === 10) opaque.add(node);
            else visit(child, level + 1);
        });
    };
    visit(document, 1);
    if (opaque.size === 0) return document;
    return mapMcpJsonSchema(document, node => opaque.has(node) ? {
        type: 'object', description: [node.description,
            'Nested value: see action_spec_get for the full input shape; the server validates every nested value.',
        ].filter(Boolean).join(' '),
    } : node);
}

function unfreezeJsonValue<T>(value: T): T {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        let cloned: unknown[] | null = Object.isFrozen(value) ? value.slice() : null;
        for (let i = 0; i < value.length; i += 1) {
            const item = value[i];
            const next = unfreezeJsonValue(item);
            if (next !== item) {
                cloned ??= value.slice();
                cloned[i] = next;
            }
        }
        return (cloned ?? value) as T;
    }
    const record = value as Record<string, unknown>;
    let cloned: Record<string, unknown> | null = Object.isFrozen(record) ? { ...record } : null;
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        const child = record[key];
        const next = unfreezeJsonValue(child);
        if (next !== child) {
            cloned ??= { ...record };
            cloned[key] = next;
        }
    }
    return (cloned ?? value) as T;
}

/** Fast plain-JSON clone avoiding V8 structuredClone serialization overhead on cached schemas. */
function cloneJsonValue<T>(value: T): T {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        const len = value.length;
        const out = new Array<unknown>(len);
        for (let i = 0; i < len; i += 1) {
            out[i] = cloneJsonValue(value[i]);
        }
        return out as T;
    }
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i]!;
        out[key] = cloneJsonValue(record[key]);
    }
    return out as T;
}

const frozenInputSchemaProjectionCache = new WeakMap<JsonSchemaObject, JsonSchemaObject>();

function isCacheableFrozenSchema(schema: JsonSchemaObject): boolean {
    if (!Object.isFrozen(schema)) return false;
    const props = schema.properties;
    return props === undefined || typeof props !== 'object' || props === null || Object.isFrozen(props);
}

/**
 * Provider-facing presentation only. MCP arguments remain the original flat
 * object, and the original Action/plugin validator still checks every call.
 * Providers reject root combinators, so expose their fields on one object:
 * alternatives require only common fields; intersections combine requirements.
 * Cross-field/variant correlations remain authoritative at call validation.
 */
export function projectMcpToolInputJsonSchema(schema: JsonSchemaObject): JsonSchemaObject {
    const cacheable = isCacheableFrozenSchema(schema);
    if (cacheable) {
        const cached = frozenInputSchemaProjectionCache.get(schema);
        if (cached !== undefined) return cloneJsonValue(cached);
    }
    const features = inspectSchemaFeatures(schema);
    const hasRootCombinator = Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf) || Array.isArray(schema.allOf) || typeof schema.$ref === 'string';
    const rootProjected = projectMcpToolObjectRoot(schema, features);
    const depthProjected = (features.maxDepth >= 8 || features.hasRef || hasRootCombinator)
        ? projectSchemaDepth(rootProjected)
        : rootProjected;
    // projectActionSchemaForToolAdvertisement deep-clones via JSON.parse(JSON.stringify)
    // and only reads the input schema directly when inlining scalar #/definitions/ or #/$defs/ refs.
    const needsUnfreeze = features.hasRef && (
        features.hasDefinitionsOrDefs
        || depthProjected.definitions !== undefined
        || depthProjected.$defs !== undefined
    );
    const projected = needsUnfreeze ? unfreezeJsonValue(depthProjected) : depthProjected;
    const result = compactToolJsonSchema(projectActionSchemaForToolAdvertisement(projected));
    if (cacheable) frozenInputSchemaProjectionCache.set(schema, cloneJsonValue(result));
    return result;
}

function projectMcpToolObjectRoot(schema: JsonSchemaObject, features: SchemaFeatureFlags): JsonSchemaObject {
    if (features.hasTupleItems) schema = projectProviderTupleItems(schema);
    if (features.hasEnumOrConst) schema = mapMcpJsonSchema(schema, projectProviderEnum);
    if (features.hasRef) schema = projectRecursiveReferences(schema);
    const projected = projectObjectInputSchema(schema, schema, new Set());
    const removed = ['anyOf', 'oneOf', 'allOf'].filter(key => Array.isArray(schema[key]));
    if (removed.length === 0) return projected;
    const definitions = asObject(schema.definitions) ?? {};
    let name = 'happierMcpInput';
    while (Object.hasOwn(definitions, name)) name += '_';
    const pointer = `#/definitions/${name}`;
    let needsOriginal = false;
    const rewrite = (ref: string) => {
        if (ref === '#' || removed.some(key => ref.startsWith(`#/${key}/`))) {
            needsOriginal = true;
            return `${pointer}${ref.slice(1)}`;
        }
        return ref;
    };
    const original = rewriteMcpJsonSchemaReferences(schema, rewrite);
    if (!needsOriginal) return projected;
    const relocated = rewriteMcpJsonSchemaReferences(projected, rewrite);
    // Only retain a source definition when an advertised reference needs its
    // removed root path. Call validation still uses schema.
    return { ...relocated, definitions: { ...asObject(relocated.definitions), [name]: original } };
}

function projectObjectInputSchema(input: JsonSchemaObject, document: JsonSchemaObject, ancestors: ReadonlySet<JsonSchemaObject>): JsonSchemaObject {
    const visited = new Set(ancestors).add(input);
    const referenced = referencedObject(document, input.$ref);
    let schema = input;
    if (referenced && !visited.has(referenced)) {
        const { $ref: _ref, ...siblings } = input;
        schema = { ...siblings, allOf: [referenced, ...(Array.isArray(input.allOf) ? input.allOf : [])] };
    }
    const result: Record<string, unknown> = { ...schema, type: 'object' };
    let properties = { ...asObject(schema.properties) };
    const required = new Set(requiredFields(schema));
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
        const rawBranches = schema[key];
        if (!Array.isArray(rawBranches)) continue;
        const branches = rawBranches.map(branch => projectObjectInputSchema(asObject(branch) ?? {}, document, visited));
        const branchProperties = branches.map(branch => asObject(branch.properties) ?? {});
        const names = new Set<string>();
        for (const fields of branchProperties) {
            for (const fieldName of Object.keys(fields)) names.add(fieldName);
        }
        const projectedProperties: Record<string, unknown> = {};
        for (const name of names) {
            const alternatives: unknown[] = [];
            for (let i = 0; i < branches.length; i += 1) {
                const fields = branchProperties[i]!;
                if (Object.hasOwn(fields, name)) {
                    alternatives.push(fields[name]);
                } else if (key !== 'allOf') {
                    // An open alternative can accept a field declared by another
                    // branch, so its additional-property schema must also be allowed.
                    const branch = branches[i]!;
                    if (branch.additionalProperties !== false) {
                        alternatives.push(branch.additionalProperties ?? {});
                    }
                }
            }
            if (alternatives.length <= 1) {
                projectedProperties[name] = alternatives[0];
            } else {
                const first = alternatives[0];
                let allSameRef = true;
                for (let i = 1; i < alternatives.length; i += 1) {
                    if (alternatives[i] !== first) {
                        allSameRef = false;
                        break;
                    }
                }
                if (allSameRef) {
                    projectedProperties[name] = first;
                } else {
                    const uniqueByJson = new Map<string, unknown>();
                    for (const value of alternatives) {
                        const serialized = JSON.stringify(value);
                        if (!uniqueByJson.has(serialized)) uniqueByJson.set(serialized, value);
                    }
                    const unique = [...uniqueByJson.values()];
                    projectedProperties[name] = unique.length === 1 ? unique[0] : { [key === 'allOf' ? 'allOf' : 'anyOf']: unique };
                }
            }
        }
        const mergedProperties: Record<string, unknown> = { ...properties };
        for (const name of names) {
            if (!Object.hasOwn(mergedProperties, name)) {
                mergedProperties[name] = projectedProperties[name];
            } else {
                mergedProperties[name] = { allOf: [mergedProperties[name], projectedProperties[name]] };
            }
        }
        properties = mergedProperties;
        if (key === 'allOf') {
            for (const branch of branches) {
                for (const name of requiredFields(branch)) required.add(name);
            }
        } else if (branches.length > 0) {
            const branchRequiredSets = branches.map(branch => new Set(requiredFields(branch)));
            for (const name of branchRequiredSets[0]!) {
                let inAll = true;
                for (let i = 1; i < branchRequiredSets.length; i += 1) {
                    if (!branchRequiredSets[i]!.has(name)) {
                        inAll = false;
                        break;
                    }
                }
                if (inAll) required.add(name);
            }
        }
        const closed = (branch: JsonSchemaObject) => branch.additionalProperties === false && branch.patternProperties === undefined;
        if (result.additionalProperties === undefined && branches.length > 0
            && (key === 'allOf' ? branches.some(closed) : branches.every(closed))) {
            result.additionalProperties = false;
        }
        delete result[key];
    }
    result.properties = properties;
    if (required.size > 0) result.required = [...required];
    return result;
}
