import type { FastifyBaseLogger, FastifyInstance, RawReplyDefaultExpression, RawRequestDefaultExpression, RawServerDefault } from 'fastify';
import { ResponseSerializationError, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { core } from 'zod/mini';
import { deferZodSchemaForParser, getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';

/** Configure the API's native Zod request and response admission. */
export function enableSchemaValidation<Logger extends FastifyBaseLogger>(app: FastifyInstance<
    RawServerDefault,
    RawRequestDefaultExpression<RawServerDefault>,
    RawReplyDefaultExpression<RawServerDefault>,
    Logger
>): void {
    app.setValidatorCompiler(lazyUnwrappingValidatorCompiler);
    app.setSerializerCompiler(admittedResponseSerializerCompiler);
    app.addHook('onRoute', route => {
        const schema = route.schema;
        if (!schema) return;
        // Fastify probes Fluent markers/prototypes while normalizing routes.
        // Its native lazy schema is the framework handle; the original shared
        // definition is resolved only by actual parsing or explicit projection.
        for (const key of ['body', 'params', 'querystring', 'query', 'headers']) {
            const value: unknown = Reflect.get(schema, key);
            if (value !== undefined) {
                const parser = deferZodSchemaForParser(value);
                if (parser !== value && parser !== null && typeof parser === 'object') declaredSchemas.set(parser, value);
                Reflect.set(schema, key, parser);
            }
        }
        if (schema.response) {
            schema.response = Object.fromEntries<unknown>(Object.entries(schema.response)
                .map(([status, value]) => {
                    const parser = deferZodSchemaForParser(value);
                    if (parser !== value && parser !== null && typeof parser === 'object') declaredSchemas.set(parser, value);
                    return [status, parser];
                }));
        }
    });
}

// Response objects already parsed by the exact schema a route declares for that status.
// Weakly held: an entry lives only as long as the response object it describes.
const preSerializedResponseSymbol = Symbol('pre-serialized-response');
type PreSerializedResponse = Readonly<{
    [preSerializedResponseSymbol]: true;
    schema: unknown;
    json: string;
}>;
const orderedAssembledResponseSymbol = Symbol('ordered-assembled-response');
type OrderedAssembledResponse = Readonly<{
    [orderedAssembledResponseSymbol]: true;
    schema: unknown;
}>;
const admittedResponses = new WeakMap<object, unknown>();
// Fastify hands the validator/serializer the deferred parser handle installed above;
// map it back to the original declared schema so first traffic can unwrap to concrete.
const declaredSchemas = new WeakMap<object, unknown>();

function resolveConcreteZodSchema(declared: object): unknown {
    Reflect.get(declared, '_zod');
    return getResolvedLazyDefinitionValue(declared);
}

type FastObjectFieldRule =
    | Readonly<{ kind: 'required_string'; key: string; minLength: number }>
    | Readonly<{ kind: 'optional_string'; key: string; minLength: number }>
    | Readonly<{ kind: 'optional_absent_only'; key: string }>;

type FastObjectValidator = (data: unknown) => { value: unknown } | null;

// Fastify creates `request.params` and `request.query` via `new NullObject()` whose
// prototype is an empty `Object.create(null)` object. Cache the verified empty
// null-prototype singleton so hot ingress validation checks it in one pointer comparison.
let verifiedEmptyNullProto: object | null = null;
function isSafeFlatObjectPrototype(proto: unknown): boolean {
    if (proto === Object.prototype || proto === null) return true;
    if (proto === verifiedEmptyNullProto) return true;
    if (
        typeof proto === 'object'
        && Object.getPrototypeOf(proto) === null
        && Reflect.ownKeys(proto).length === 0
    ) {
        verifiedEmptyNullProto = proto;
        return true;
    }
    return false;
}

function extractSimpleStringMinLength(def: Record<string, unknown>): number | null {
    const checks = def.checks;
    if (checks === undefined) return 0;
    if (!Array.isArray(checks)) return null;
    let minLength = 0;
    for (let i = 0; i < checks.length; i += 1) {
        const check = checks[i];
        if (check === null || typeof check !== 'object') return null;
        const cZod = Reflect.get(check, '_zod');
        const cDef = cZod !== null && typeof cZod === 'object' ? Reflect.get(cZod, 'def') : undefined;
        if (cDef === null || typeof cDef !== 'object') return null;
        if (Reflect.get(cDef, 'check') !== 'min_length') return null;
        const minimum = Reflect.get(cDef, 'minimum');
        if (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0) return null;
        if (minimum > minLength) minLength = minimum;
    }
    return minLength;
}

/**
 * Compile a zero-Zod fast path for flat object ingress schemas (params, empty
 * optional querystrings, absent optional loose headers). Any non-matching,
 * complex, or invalid input returns null and fails closed through core.safeParse.
 */
function tryCompileFastObjectValidator(schema: core.$ZodType): FastObjectValidator | null {
    let current: object = schema;
    let allowUndefined = false;
    let def = readDefinition(current);
    if (!def) return null;
    if (def.type === 'optional') {
        if (Array.isArray(def.checks) && def.checks.length > 0) return null;
        if (def.innerType === null || typeof def.innerType !== 'object') return null;
        allowUndefined = true;
        current = def.innerType;
        def = readDefinition(current);
        if (!def) return null;
    }
    if (def.type !== 'object') return null;
    if (Array.isArray(def.checks) && def.checks.length > 0) return null;
    let mode: 'strip' | 'strict' | 'loose';
    if (def.catchall === undefined) {
        mode = 'strip';
    } else if (typeof def.catchall === 'object' && def.catchall !== null) {
        const catchallType = readDefinition(def.catchall)?.type;
        if (catchallType === 'never') mode = 'strict';
        else if (catchallType === 'unknown') mode = 'loose';
        else return null;
    } else {
        return null;
    }
    const shape = def.shape;
    if (shape === null || typeof shape !== 'object') return null;
    const shapeRecord = shape as Record<string, unknown>;
    const shapeKeys = Object.keys(shapeRecord);
    const rules: FastObjectFieldRule[] = [];
    const rulesByKey = mode === 'strict' ? (Object.create(null) as Record<string, true>) : null;
    for (let i = 0; i < shapeKeys.length; i += 1) {
        const key = shapeKeys[i]!;
        const field = shapeRecord[key];
        if (field === null || typeof field !== 'object') return null;
        const fieldDef = readDefinition(field);
        if (!fieldDef) return null;
        if (rulesByKey !== null) rulesByKey[key] = true;
        const fieldType = fieldDef.type;
        if (fieldType === 'string') {
            const minLength = extractSimpleStringMinLength(fieldDef);
            if (minLength === null) return null;
            rules.push({ kind: 'required_string', key, minLength });
        } else if (fieldType === 'optional') {
            if (Array.isArray(fieldDef.checks) && fieldDef.checks.length > 0) return null;
            if (fieldDef.innerType === null || typeof fieldDef.innerType !== 'object') return null;
            const innerDef = readDefinition(fieldDef.innerType);
            if (!innerDef) return null;
            const innerType = innerDef.type;
            if (innerType === 'default' || innerType === 'prefault' || innerType === 'transform' || innerType === 'catch') {
                return null;
            }
            if (innerType === 'string') {
                const minLength = extractSimpleStringMinLength(innerDef);
                rules.push(minLength !== null
                    ? { kind: 'optional_string', key, minLength }
                    : { kind: 'optional_absent_only', key });
            } else {
                rules.push({ kind: 'optional_absent_only', key });
            }
        } else {
            return null;
        }
    }
    const ruleCount = rules.length;
    return function validateFastFlatObject(data: unknown): { value: unknown } | null {
        if (data === undefined) return allowUndefined ? { value: undefined } : null;
        if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
        if (!isSafeFlatObjectPrototype(Object.getPrototypeOf(data))) return null;
        const record = data as Record<string, unknown>;
        if (mode === 'loose') {
            for (let i = 0; i < ruleCount; i += 1) {
                const rule = rules[i]!;
                const v = record[rule.key];
                if (rule.kind === 'required_string') {
                    if (typeof v !== 'string' || v.length < rule.minLength) return null;
                } else if (rule.kind === 'optional_string') {
                    if (v === undefined) {
                        if (rule.key in record) return null;
                    } else if (typeof v !== 'string' || v.length < rule.minLength) {
                        return null;
                    }
                } else {
                    if (v !== undefined || rule.key in record) return null;
                }
            }
            return { value: { ...record } };
        }
        const out: Record<string, unknown> = {};
        for (let i = 0; i < ruleCount; i += 1) {
            const rule = rules[i]!;
            const v = record[rule.key];
            if (rule.kind === 'required_string') {
                if (typeof v !== 'string' || v.length < rule.minLength) return null;
                out[rule.key] = v;
            } else if (rule.kind === 'optional_string') {
                if (v === undefined) {
                    if (rule.key in record) return null;
                } else if (typeof v !== 'string' || v.length < rule.minLength) {
                    return null;
                } else {
                    out[rule.key] = v;
                }
            } else {
                if (v !== undefined || rule.key in record) return null;
            }
        }
        if (rulesByKey !== null) {
            for (const key in record) {
                if (rulesByKey[key] === undefined) return null;
            }
        }
        return { value: out };
    };
}

const lazyUnwrappingValidatorCompiler: typeof validatorCompiler = route => {
    const declared = route.schema !== null && typeof route.schema === 'object'
        ? declaredSchemas.get(route.schema) : undefined;
    if (!declared || typeof declared !== 'object') {
        if (route.schema instanceof core.$ZodType) {
            const concrete = route.schema;
            const fastValidate = tryCompileFastObjectValidator(concrete);
            let errorFallback: ReturnType<typeof validatorCompiler> | undefined;
            return function validateConcreteZodSchema(data: unknown) {
                if (fastValidate !== null) {
                    const fast = fastValidate(data);
                    if (fast !== null) return fast;
                }
                const result = core.safeParse(concrete, data);
                if (!result.error) return { value: result.data };
                return (errorFallback ??= validatorCompiler(route))(data);
            };
        }
        return validatorCompiler(route);
    }
    let concreteSchema: core.$ZodType | null | undefined;
    let fastValidate: FastObjectValidator | null = null;
    let fallbackValidate: ReturnType<typeof validatorCompiler> | undefined;
    return function validateLazyZodSchema(data: unknown) {
        if (concreteSchema === undefined) {
            const concrete = resolveConcreteZodSchema(declared);
            if (concrete instanceof core.$ZodType) {
                concreteSchema = concrete;
                fastValidate = tryCompileFastObjectValidator(concrete);
            } else {
                concreteSchema = null;
                fallbackValidate = validatorCompiler(route);
            }
        }
        if (concreteSchema === null) {
            return fallbackValidate!(data);
        }
        if (fastValidate !== null) {
            const fast = fastValidate(data);
            if (fast !== null) return fast;
        }
        const result = core.safeParse(concreteSchema, data);
        if (!result.error) return { value: result.data };
        return (fallbackValidate ??= validatorCompiler({ ...route, schema: concreteSchema }))(data);
    };
};

function deepFreezeAdmittedValue<T>(value: T): T {
    if (value === null || typeof value !== 'object') return value;
    if (Object.isFrozen(value)) return value;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) deepFreezeAdmittedValue(value[i]);
        return Object.freeze(value);
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i += 1) deepFreezeAdmittedValue(record[keys[i]!]);
    return Object.freeze(value);
}

const concreteAdmitSchemas = new WeakMap<object, { parse(value: unknown): unknown }>();

function unwrapAdmitSchema<TSchema extends { parse(value: unknown): unknown }>(schema: TSchema): { parse(value: unknown): unknown } {
    const cached = concreteAdmitSchemas.get(schema);
    if (cached !== undefined) return cached;
    const concrete = resolveConcreteZodSchema(schema);
    const resolved = concrete !== null && typeof concrete === 'object' && typeof (concrete as { parse?: unknown }).parse === 'function'
        ? (concrete as { parse(value: unknown): unknown })
        : schema;
    concreteAdmitSchemas.set(schema, resolved);
    return resolved;
}

/**
 * Parse a response once at its producer. When `schema` is the route's declared schema for the
 * status sent, the response serializer emits this object without parsing it again. Any other
 * payload (unadmitted, admitted by another schema, or replaced by a hook) is still parsed there.
 */
export function admitResponse<TSchema extends { parse(value: unknown): unknown }>(schema: TSchema, value: unknown): ReturnType<TSchema['parse']> {
    const admitted = unwrapAdmitSchema(schema).parse(value);
    if (admitted !== null && typeof admitted === 'object') admittedResponses.set(admitted, schema);
    return admitted as ReturnType<TSchema['parse']>;
}

/**
 * Parse an immutable response once at its producer, deeply freeze it, and pre-serialize its JSON
 * wire representation once. On warm reuse for the exact route schema, the serializer returns the
 * cached JSON string directly without re-parsing or re-stringifying. Any other payload (unadmitted,
 * admitted by a different schema, or replaced by a hook) still falls back to full schema validation.
 */
export function admitImmutableResponse<TSchema extends { parse(value: unknown): unknown }>(
    schema: TSchema,
    value: unknown,
): ReturnType<TSchema['parse']> {
    const admitted = unwrapAdmitSchema(schema).parse(value);
    if (admitted !== null && typeof admitted === 'object') {
        const json = JSON.stringify(admitted);
        // Materialize a detached JSON copy before freezing so shared Zod `.default(...)`
        // objects or caller-owned nested references are never frozen in place.
        const detached = deepFreezeAdmittedValue(JSON.parse(json) as object);
        admittedResponses.set(detached, {
            [preSerializedResponseSymbol]: true,
            schema,
            json,
        } satisfies PreSerializedResponse);
        return detached as ReturnType<TSchema['parse']>;
    }
    return admitted as ReturnType<TSchema['parse']>;
}

/**
 * Record a response its producer assembled only from members it admitted itself (each stored
 * value through its own schema, every other member typed construction), for the route that
 * declares `schema` for the status sent. The serializer then emits it without a second parse.
 * The same identity rule as `admitResponse` applies: a hook that replaces the object is parsed.
 */
export function recordAssembledResponse<T extends object>(
    schema: object,
    value: T,
    options?: Readonly<{ order?: 'declared' }>,
): T {
    admittedResponses.set(
        value,
        options?.order === 'declared'
            ? ({ [orderedAssembledResponseSymbol]: true, schema } satisfies OrderedAssembledResponse)
            : schema,
    );
    return value;
}

/**
 * Returns the pre-serialized JSON string captured by `admitImmutableResponse`
 * when `value` carries one, avoiding a duplicate `JSON.stringify` pass for ETags.
 */
export function readPreSerializedResponseJson(value: unknown): string | null {
    if (value === null || typeof value !== 'object') return null;
    const admitted = admittedResponses.get(value);
    if (
        typeof admitted === 'object'
        && admitted !== null
        && preSerializedResponseSymbol in admitted
    ) {
        return (admitted as PreSerializedResponse).json;
    }
    return null;
}

type NestedMemberOrder = {
    readonly key: string;
    readonly kind: 'object' | 'array';
    readonly schema: object;
    /** Lazily cached concrete child order/inner schema to avoid per-row WeakMap lookups. */
    cachedObjectOrder?: DeclaredOrder | null;
    cachedArrayInner?: InnerSchema;
    cachedArrayElementOrder?: DeclaredOrder | null;
};
type DeclaredOrder = Readonly<{
    keys: readonly string[];
    quotedKeyPrefixes: readonly string[];
    commaQuotedKeyPrefixes: readonly string[];
    hasArrayIndexKey: boolean;
    hasObjectProtoKey: boolean;
    keyIndices: Readonly<Record<string, number>>;
    nested: readonly NestedMemberOrder[];
    nestedByIndex: readonly (NestedMemberOrder | undefined)[] | null;
    nestedMask0: number;
    nestedMask1: number;
    nestedMask2: number;
}>;

function isCanonicalArrayIndex(key: string): boolean {
    const len = key.length;
    if (len === 0 || len > 10) return false;
    const c0 = key.charCodeAt(0);
    if (c0 === 0x30) return len === 1;
    if (c0 < 0x31 || c0 > 0x39) return false;
    for (let i = 1; i < len; i += 1) {
        const c = key.charCodeAt(i);
        if (c < 0x30 || c > 0x39) return false;
    }
    return Number(key) < 4294967295;
}
const declaredOrders = new WeakMap<object, DeclaredOrder | null>();

function readDefinition(schema: object): Record<string, unknown> | undefined {
    const resolved = getResolvedLazyDefinitionValue(schema);
    const internals: unknown = Reflect.get(resolved, '_zod');
    const definition: unknown = internals !== null && typeof internals === 'object' ? Reflect.get(internals, 'def') : undefined;
    return definition !== null && typeof definition === 'object' ? definition as Record<string, unknown> : undefined;
}

// Optional/nullable/readonly wrappers and arrays carry their inner schema's order; unions, pipes and
// every other kind are left as produced (their parse output order is the producer's choice).
type InnerSchema = Readonly<{ kind: 'object' | 'array'; schema: object }> | null;
const innerSchemas = new WeakMap<object, InnerSchema>();

function innerObjectOrArraySchema(schema: object): InnerSchema {
    let inner = innerSchemas.get(schema);
    if (inner === undefined) {
        inner = resolveInnerObjectOrArraySchema(schema) ?? null;
        innerSchemas.set(schema, inner);
    }
    return inner;
}

function resolveInnerObjectOrArraySchema(schema: object): Readonly<{ kind: 'object' | 'array'; schema: object }> | undefined {
    let current: object | undefined = schema;
    for (let depth = 0; current && depth < 8; depth++) {
        const definition = readDefinition(current);
        if (!definition) return undefined;
        if (definition.type === 'object') return { kind: 'object', schema: current };
        if (definition.type === 'array') return typeof definition.element === 'object' && definition.element !== null
            ? { kind: 'array', schema: definition.element } : undefined;
        if (definition.type !== 'optional' && definition.type !== 'nullable' && definition.type !== 'readonly') return undefined;
        current = typeof definition.innerType === 'object' && definition.innerType !== null ? definition.innerType : undefined;
    }
    return undefined;
}

function hasOrderableTarget(inner: NonNullable<InnerSchema>): boolean {
    let current: NonNullable<InnerSchema> | null = inner;
    for (let depth = 0; current !== null && depth < 8; depth += 1) {
        if (current.kind === 'object') {
            const shape = readDefinition(current.schema)?.shape;
            return shape !== null && typeof shape === 'object';
        }
        current = innerObjectOrArraySchema(current.schema);
    }
    return false;
}

function declaredOrder(schema: object): DeclaredOrder | null {
    let order = declaredOrders.get(schema);
    if (order === undefined) {
        const shape = readDefinition(schema)?.shape;
        if (shape !== null && typeof shape === 'object') {
            const shapeRecord = shape as Record<string, unknown>;
            const keys = Object.keys(shapeRecord);
            const quotedKeyPrefixes = new Array<string>(keys.length);
            const commaQuotedKeyPrefixes = new Array<string>(keys.length);
            let hasArrayIndexKey = false;
            let hasObjectProtoKey = false;
            const keyIndices = Object.create(null) as Record<string, number>;
            const nested: NestedMemberOrder[] = [];
            let nestedByIndex: (NestedMemberOrder | undefined)[] | null = null;
            let nestedMask0 = 0;
            let nestedMask1 = 0;
            let nestedMask2 = 0;
            for (let i = 0; i < keys.length; i += 1) {
                const key = keys[i]!;
                const qp = JSON.stringify(key) + ':';
                quotedKeyPrefixes[i] = qp;
                commaQuotedKeyPrefixes[i] = ',' + qp;
                if (!hasArrayIndexKey && isCanonicalArrayIndex(key)) hasArrayIndexKey = true;
                if (!hasObjectProtoKey && key in Object.prototype) hasObjectProtoKey = true;
                keyIndices[key] = i;
                const member = shapeRecord[key];
                if (member !== null && typeof member === 'object') {
                    const inner = innerObjectOrArraySchema(member);
                    if (inner !== null && hasOrderableTarget(inner)) {
                        const entry: NestedMemberOrder = { key, kind: inner.kind, schema: inner.schema };
                        nested.push(entry);
                        (nestedByIndex ??= new Array<NestedMemberOrder | undefined>(keys.length))[i] = entry;
                        if (i < 32) nestedMask0 |= 1 << i;
                        else if (i < 64) nestedMask1 |= 1 << (i - 32);
                        else if (i < 96) nestedMask2 |= 1 << (i - 64);
                    }
                }
            }
            order = { keys, quotedKeyPrefixes, commaQuotedKeyPrefixes, hasArrayIndexKey, hasObjectProtoKey, keyIndices, nested, nestedByIndex, nestedMask0, nestedMask1, nestedMask2 };
        } else {
            order = null;
        }
        declaredOrders.set(schema, order);
    }
    return order;
}

function orderValue(schema: object, value: unknown): unknown {
    if (value === null || typeof value !== 'object') return value;
    const inner = innerObjectOrArraySchema(schema);
    if (!inner) return value;
    if (inner.kind === 'array') return Array.isArray(value) ? orderArray(inner.schema, value) : value;
    return Array.isArray(value) ? value : orderObject(inner.schema, value as Record<string, unknown>);
}

function orderObject(schema: object, source: Record<string, unknown>): Record<string, unknown> {
    const order = declaredOrder(schema);
    if (!order) return source;
    return orderObjectWithOrder(order, source);
}

function orderNestedEntry(entry: NestedMemberOrder, current: object): unknown {
    if (entry.kind === 'array') {
        if (!Array.isArray(current)) return current;
        let elementInner = entry.cachedArrayInner;
        if (elementInner === undefined) {
            elementInner = innerObjectOrArraySchema(entry.schema);
            entry.cachedArrayInner = elementInner;
        }
        if (elementInner === null) return current;
        if (elementInner.kind === 'object') {
            let elementOrder = entry.cachedArrayElementOrder;
            if (elementOrder === undefined) {
                elementOrder = declaredOrder(elementInner.schema);
                entry.cachedArrayElementOrder = elementOrder;
            }
            return elementOrder === null ? current : orderObjectArrayWithOrder(elementOrder, current);
        }
        return orderArrayWithInner(elementInner, current);
    }
    if (Array.isArray(current)) return current;
    let childOrder = entry.cachedObjectOrder;
    if (childOrder === undefined) {
        childOrder = declaredOrder(entry.schema);
        entry.cachedObjectOrder = childOrder;
    }
    return childOrder === null ? current : orderObjectWithOrder(childOrder, current as Record<string, unknown>);
}

function orderObjectWithOrder(order: DeclaredOrder, source: Record<string, unknown>): Record<string, unknown> {
    // Members already in declared order (and unchanged below) keep the producer's object.
    const proto = Object.getPrototypeOf(source);
    const isPlain = proto === Object.prototype || proto === null;
    const keys = order.keys;
    const keyCount = keys.length;
    const keyIndices = order.keyIndices;
    const nestedByIndex = order.nestedByIndex;

    if (isPlain && nestedByIndex === null) {
        // Fast leaf-object path: no nested objects or arrays to recurse into.
        const useBitmask = keyCount <= 96;
        let expected = 0;
        let seenPassthrough = false;
        let outOfOrder = false;
        let m0 = 0;
        let m1 = 0;
        let m2 = 0;
        let presentDeclaredCount = 0;
        let minDeclaredIdx = keyCount;
        let maxDeclaredIdx = -1;
        let passthroughKeys: string[] | undefined;

        for (const key in source) {
            let idx: number | undefined;
            if (!outOfOrder && expected < keyCount && key === keys[expected]) {
                idx = expected;
                if (seenPassthrough) outOfOrder = true;
                else expected++;
            } else {
                idx = keyIndices[key];
                if (idx === undefined) {
                    seenPassthrough = true;
                    if (passthroughKeys === undefined) passthroughKeys = [key];
                    else passthroughKeys.push(key);
                } else if (!outOfOrder) {
                    if (seenPassthrough || idx < expected) outOfOrder = true;
                    else expected = idx + 1;
                }
            }
            if (idx !== undefined) {
                if (useBitmask) {
                    if (idx < 32) m0 |= 1 << idx;
                    else if (idx < 64) m1 |= 1 << (idx - 32);
                    else m2 |= 1 << (idx - 64);
                } else {
                    presentDeclaredCount++;
                    if (idx < minDeclaredIdx) minDeclaredIdx = idx;
                    if (idx > maxDeclaredIdx) maxDeclaredIdx = idx;
                }
            }
        }
        if (!outOfOrder) return source;
        const ordered: Record<string, unknown> = {};
        if (useBitmask) {
            while (m0 !== 0) {
                const low = m0 & -m0;
                const key = keys[31 - Math.clz32(low)]!;
                m0 ^= low;
                ordered[key] = source[key];
            }
            while (m1 !== 0) {
                const low = m1 & -m1;
                const key = keys[63 - Math.clz32(low)]!;
                m1 ^= low;
                ordered[key] = source[key];
            }
            while (m2 !== 0) {
                const low = m2 & -m2;
                const key = keys[95 - Math.clz32(low)]!;
                m2 ^= low;
                ordered[key] = source[key];
            }
        } else {
            let copiedDeclared = 0;
            for (let index = minDeclaredIdx; index <= maxDeclaredIdx && copiedDeclared < presentDeclaredCount; index++) {
                const key = keys[index]!;
                const raw = source[key];
                if (raw !== undefined || (key in source && Object.hasOwn(source, key))) {
                    ordered[key] = raw;
                    copiedDeclared++;
                }
            }
        }
        if (passthroughKeys !== undefined) {
            for (let i = 0; i < passthroughKeys.length; i++) {
                const key = passthroughKeys[i]!;
                ordered[key] = source[key];
            }
        }
        return ordered;
    }

    if (isPlain) {
        // Single-pass scan over present keys only: uses a 96-bit Smi bitmask for
        // schemas up to 96 keys (e.g. V2SessionRecordSchema's 70 keys) so Pass 2
        // visits ONLY present keys with zero absent-key probes or Object.hasOwn checks.
        const useBitmask = keyCount <= 96;
        const nMask0 = order.nestedMask0;
        const nMask1 = order.nestedMask1;
        const nMask2 = order.nestedMask2;
        let expected = 0;
        let seenPassthrough = false;
        let outOfOrder = false;
        let m0 = 0;
        let m1 = 0;
        let m2 = 0;
        let presentDeclaredCount = 0;
        let minDeclaredIdx = keyCount;
        let maxDeclaredIdx = -1;
        let passthroughKeys: string[] | undefined;
        let singleChangedKey: string | undefined;
        let singleChangedValue: unknown;
        let values: Map<string, unknown> | undefined;

        for (const key in source) {
            let idx: number | undefined;
            if (!outOfOrder && expected < keyCount && key === keys[expected]) {
                idx = expected;
                if (seenPassthrough) outOfOrder = true;
                else expected++;
            } else {
                idx = keyIndices[key];
                if (idx === undefined) {
                    seenPassthrough = true;
                    if (passthroughKeys === undefined) passthroughKeys = [key];
                    else passthroughKeys.push(key);
                } else if (!outOfOrder) {
                    if (seenPassthrough || idx < expected) outOfOrder = true;
                    else expected = idx + 1;
                }
            }
            if (idx !== undefined) {
                let isNested: boolean;
                if (useBitmask) {
                    if (idx < 32) {
                        const bit = 1 << idx;
                        m0 |= bit;
                        isNested = (nMask0 & bit) !== 0;
                    } else if (idx < 64) {
                        const bit = 1 << (idx - 32);
                        m1 |= bit;
                        isNested = (nMask1 & bit) !== 0;
                    } else {
                        const bit = 1 << (idx - 64);
                        m2 |= bit;
                        isNested = (nMask2 & bit) !== 0;
                    }
                } else {
                    presentDeclaredCount++;
                    if (idx < minDeclaredIdx) minDeclaredIdx = idx;
                    if (idx > maxDeclaredIdx) maxDeclaredIdx = idx;
                    isNested = nestedByIndex !== null && nestedByIndex[idx] !== undefined;
                }
                if (isNested) {
                    const entry = nestedByIndex![idx]!;
                    const current = source[key];
                    if (current !== null && typeof current === 'object') {
                        const value = orderNestedEntry(entry, current);
                        if (value !== current) {
                            if (values !== undefined) {
                                values.set(key, value);
                            } else if (singleChangedKey === undefined) {
                                singleChangedKey = key;
                                singleChangedValue = value;
                            } else {
                                values = new Map<string, unknown>();
                                values.set(singleChangedKey, singleChangedValue);
                                values.set(key, value);
                            }
                        }
                    }
                }
            }
        }

        const hasNestedChange = singleChangedKey !== undefined;
        if (!outOfOrder && !hasNestedChange) return source;

        if (!outOfOrder) {
            const ordered: Record<string, unknown> = { ...source };
            if (values !== undefined) {
                for (const [k, v] of values) ordered[k] = v;
            } else {
                ordered[singleChangedKey!] = singleChangedValue;
            }
            return ordered;
        }
        const ordered: Record<string, unknown> = {};
        if (useBitmask) {
            if (hasNestedChange) {
                while (m0 !== 0) {
                    const low = m0 & -m0;
                    const key = keys[31 - Math.clz32(low)]!;
                    m0 ^= low;
                    ordered[key] = values !== undefined
                        ? (values.has(key) ? values.get(key) : source[key])
                        : (key === singleChangedKey ? singleChangedValue : source[key]);
                }
                while (m1 !== 0) {
                    const low = m1 & -m1;
                    const key = keys[63 - Math.clz32(low)]!;
                    m1 ^= low;
                    ordered[key] = values !== undefined
                        ? (values.has(key) ? values.get(key) : source[key])
                        : (key === singleChangedKey ? singleChangedValue : source[key]);
                }
                while (m2 !== 0) {
                    const low = m2 & -m2;
                    const key = keys[95 - Math.clz32(low)]!;
                    m2 ^= low;
                    ordered[key] = values !== undefined
                        ? (values.has(key) ? values.get(key) : source[key])
                        : (key === singleChangedKey ? singleChangedValue : source[key]);
                }
            } else {
                while (m0 !== 0) {
                    const low = m0 & -m0;
                    const key = keys[31 - Math.clz32(low)]!;
                    m0 ^= low;
                    ordered[key] = source[key];
                }
                while (m1 !== 0) {
                    const low = m1 & -m1;
                    const key = keys[63 - Math.clz32(low)]!;
                    m1 ^= low;
                    ordered[key] = source[key];
                }
                while (m2 !== 0) {
                    const low = m2 & -m2;
                    const key = keys[95 - Math.clz32(low)]!;
                    m2 ^= low;
                    ordered[key] = source[key];
                }
            }
        } else {
            let copiedDeclared = 0;
            for (let index = minDeclaredIdx; index <= maxDeclaredIdx && copiedDeclared < presentDeclaredCount; index++) {
                const key = keys[index]!;
                const raw = source[key];
                if (raw !== undefined || (key in source && Object.hasOwn(source, key))) {
                    ordered[key] = values !== undefined
                        ? (values.has(key) ? values.get(key) : raw)
                        : (key === singleChangedKey ? singleChangedValue : raw);
                    copiedDeclared++;
                }
            }
        }
        if (passthroughKeys !== undefined) {
            for (let i = 0; i < passthroughKeys.length; i++) {
                const key = passthroughKeys[i]!;
                ordered[key] = source[key];
            }
        }
        return ordered;
    }

    let changed = false;
    let singleChangedKey: string | undefined;
    let singleChangedValue: unknown;
    let values: Map<string, unknown> | undefined;
    const sourceKeys = Object.keys(source);
    const sourceCount = sourceKeys.length;
    let expected = 0;
    let seenPassthrough = false;
    for (let index = 0; index < sourceCount; index++) {
        const key = sourceKeys[index]!;
        let idx: number | undefined;
        if (!changed && expected < keyCount && key === keys[expected]) {
            idx = expected;
            if (seenPassthrough) changed = true;
            else expected++;
        } else {
            idx = keyIndices[key];
            if (idx === undefined) {
                seenPassthrough = true;
            } else if (!changed) {
                if (seenPassthrough || idx < expected) changed = true;
                else expected = idx + 1;
            }
        }
        if (idx !== undefined && nestedByIndex !== null) {
            const entry = nestedByIndex[idx];
            if (entry !== undefined) {
                const current = source[key];
                if (current !== null && typeof current === 'object') {
                    const value = orderNestedEntry(entry, current);
                    if (value !== current) {
                        if (values !== undefined) {
                            values.set(key, value);
                        } else if (singleChangedKey === undefined) {
                            singleChangedKey = key;
                            singleChangedValue = value;
                        } else {
                            values = new Map<string, unknown>();
                            values.set(singleChangedKey, singleChangedValue);
                            values.set(key, value);
                        }
                        changed = true;
                    }
                }
            }
        }
    }
    if (!changed) return source;
    const ordered: Record<string, unknown> = {};
    let copied = 0;
    for (let index = 0; index < keyCount; index++) {
        const key = keys[index]!;
        if (Object.hasOwn(source, key)) {
            const raw = source[key];
            ordered[key] = values !== undefined
                ? (values.has(key) ? values.get(key) : raw)
                : (key === singleChangedKey ? singleChangedValue : raw);
            copied++;
        }
    }
    if (copied < sourceCount) {
        for (let index = 0; index < sourceCount; index++) {
            const key = sourceKeys[index]!;
            if (keyIndices[key] === undefined) ordered[key] = source[key];
        }
    }
    return ordered;
}

function orderObjectArrayWithOrder(order: DeclaredOrder, source: readonly unknown[]): readonly unknown[] {
    let ordered: unknown[] | undefined;
    for (let index = 0; index < source.length; index++) {
        const item = source[index];
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
        const value = orderObjectWithOrder(order, item as Record<string, unknown>);
        if (value !== item) (ordered ??= source.slice())[index] = value;
    }
    return ordered ?? source;
}

function orderArrayWithInner(inner: NonNullable<InnerSchema>, source: readonly unknown[]): readonly unknown[] {
    if (inner.kind === 'object') {
        const order = declaredOrder(inner.schema);
        if (!order) return source;
        return orderObjectArrayWithOrder(order, source);
    }
    let ordered: unknown[] | undefined;
    const elementInner = innerObjectOrArraySchema(inner.schema);
    if (!elementInner) return source;
    for (let index = 0; index < source.length; index++) {
        const item = source[index];
        if (!Array.isArray(item)) continue;
        const value = orderArrayWithInner(elementInner, item);
        if (value !== item) (ordered ??= source.slice())[index] = value;
    }
    return ordered ?? source;
}

function orderArray(schema: object, source: readonly unknown[]): readonly unknown[] {
    const inner = innerObjectOrArraySchema(schema);
    if (!inner) return source;
    return orderArrayWithInner(inner, source);
}

/**
 * A producer-admitted value with its members in the order the schema's parse emitted them:
 * declared members in declaration order (through objects, arrays and optional/nullable
 * wrappers), then pass-through members in their own order. Values are carried as they are;
 * nothing is validated here: the producer that built the value is its validation point.
 */
export function orderAsDeclared<T extends object>(schema: object, value: T): T {
    return orderValue(schema, value) as T;
}

const MAX_DIRECT_JSON_DEPTH = 64;
const UNSAFE_JSON_STRING_RE = /[\x00-\x1f"\\\ud800-\udfff]/;
const SMALL_ARRAY_INDEX_STRINGS: readonly string[] = Array.from({ length: 256 }, (_, i) => String(i));

function stringifyJsonString(str: string): string {
    const len = str.length;
    if (len === 0) return '""';
    if (len <= 48) {
        for (let i = 0; i < len; i += 1) {
            const code = str.charCodeAt(i);
            if (code < 0x20 || code === 0x22 || code === 0x5c || (code >= 0xd800 && code <= 0xdfff)) {
                return JSON.stringify(str);
            }
        }
        return '"' + str + '"';
    }
    if (len <= 4096) {
        return UNSAFE_JSON_STRING_RE.test(str) ? JSON.stringify(str) : '"' + str + '"';
    }
    return JSON.stringify(str);
}

function stringifyJsonValue(value: unknown, depth: number, key: string): string | undefined {
    const t = typeof value;
    if (t === 'string') return stringifyJsonString(value as string);
    if (t === 'number') return Number.isFinite(value as number) ? '' + (value as number) : 'null';
    if (t === 'boolean') return value ? 'true' : 'false';
    if (value === null) return 'null';
    if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
    if (t === 'bigint') return JSON.stringify(value);
    if (depth > MAX_DIRECT_JSON_DEPTH) return JSON.stringify(value);
    const obj = value as { toJSON?: unknown };
    if (typeof obj.toJSON === 'function') {
        return stringifyJsonValue((obj.toJSON as (k: string) => unknown).call(value, key), depth + 1, key);
    }
    if (Array.isArray(value)) {
        const len = value.length;
        if (len === 0) return '[]';
        let out = '[';
        for (let i = 0; i < len; i += 1) {
            const elem = stringifyJsonValue(value[i], depth + 1, i < 256 ? SMALL_ARRAY_INDEX_STRINGS[i]! : String(i));
            out += i === 0 ? (elem ?? 'null') : ',' + (elem ?? 'null');
        }
        return out + ']';
    }
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
        const record = value as Record<string, unknown>;
        let out = '{';
        let first = true;
        for (const k in record) {
            const elem = stringifyJsonValue(record[k], depth + 1, k);
            if (elem !== undefined) {
                const keyJson = stringifyJsonString(k);
                out += first ? keyJson + ':' + elem : ',' + keyJson + ':' + elem;
                first = false;
            }
        }
        return out + '}';
    }
    return JSON.stringify(value);
}

function stringifyNestedEntry(entry: NestedMemberOrder, current: object, depth: number, key: string): string | undefined {
    if (depth > MAX_DIRECT_JSON_DEPTH) {
        return JSON.stringify(orderNestedEntry(entry, current));
    }
    if (typeof (current as { toJSON?: unknown }).toJSON === 'function') {
        return stringifyJsonValue((current as { toJSON: (k: string) => unknown }).toJSON(key), depth + 1, key);
    }
    if (entry.kind === 'array') {
        if (!Array.isArray(current)) return JSON.stringify(current);
        let elementInner = entry.cachedArrayInner;
        if (elementInner === undefined) {
            elementInner = innerObjectOrArraySchema(entry.schema);
            entry.cachedArrayInner = elementInner;
        }
        if (elementInner === null) return stringifyJsonValue(current, depth, key);
        if (elementInner.kind === 'object') {
            let elementOrder = entry.cachedArrayElementOrder;
            if (elementOrder === undefined) {
                elementOrder = declaredOrder(elementInner.schema);
                entry.cachedArrayElementOrder = elementOrder;
            }
            return elementOrder === null
                ? stringifyJsonValue(current, depth, key)
                : stringifyObjectArrayWithOrder(elementOrder, current, depth);
        }
        return stringifyArrayWithInner(elementInner, current, depth);
    }
    if (Array.isArray(current)) return stringifyJsonValue(current, depth, key);
    let childOrder = entry.cachedObjectOrder;
    if (childOrder === undefined) {
        childOrder = declaredOrder(entry.schema);
        entry.cachedObjectOrder = childOrder;
    }
    return childOrder === null
        ? JSON.stringify(current)
        : stringifyObjectWithOrder(childOrder, current as Record<string, unknown>, depth);
}

function stringifyMemberValue(
    raw: unknown,
    nested: NestedMemberOrder | undefined,
    key: string,
    depth: number,
): string | undefined {
    const t = typeof raw;
    if (t === 'string') return stringifyJsonString(raw as string);
    if (t === 'number') return Number.isFinite(raw as number) ? '' + (raw as number) : 'null';
    if (t === 'boolean') return raw ? 'true' : 'false';
    if (raw === null) return 'null';
    if (t === 'undefined' || t === 'function' || t === 'symbol') return undefined;
    if (t === 'bigint') return JSON.stringify(raw);
    if (nested !== undefined) {
        return stringifyNestedEntry(nested, raw as object, depth, key);
    }
    return stringifyJsonValue(raw, depth, key);
}

function stringifyObjectWithOrder(order: DeclaredOrder, source: Record<string, unknown>, depth: number): string {
    if (depth > MAX_DIRECT_JSON_DEPTH || order.hasArrayIndexKey || order.hasObjectProtoKey) {
        return JSON.stringify(orderObjectWithOrder(order, source));
    }
    const proto = Object.getPrototypeOf(source);
    if (proto !== Object.prototype && proto !== null) {
        return JSON.stringify(orderObjectWithOrder(order, source));
    }
    if (typeof source.toJSON === 'function') {
        return JSON.stringify(orderObjectWithOrder(order, source));
    }

    const keys = order.keys;
    const quotedKeyPrefixes = order.quotedKeyPrefixes;
    const commaQuotedKeyPrefixes = order.commaQuotedKeyPrefixes;
    const keyCount = keys.length;
    const keyIndices = order.keyIndices;
    const nestedByIndex = order.nestedByIndex;
    const useBitmask = keyCount <= 96;
    const nMask0 = order.nestedMask0;
    const nMask1 = order.nestedMask1;
    const nMask2 = order.nestedMask2;

    let expected = 0;
    let seenPassthrough = false;
    let outOfOrder = false;
    let m0 = 0;
    let m1 = 0;
    let m2 = 0;
    let presentDeclaredCount = 0;
    let minDeclaredIdx = keyCount;
    let maxDeclaredIdx = -1;
    let passthroughKeys: string[] | undefined;

    // Speculatively emit ordered JSON in Pass 1 so already-ordered objects finish in a
    // single for..in pass with zero second enumeration and zero duplicate keyIndices lookups.
    // Any object value already serialized before outOfOrder flips is cached so nested trees
    // and toJSON hooks are never evaluated twice.
    let specOut = '{';
    let specFirst = true;
    let cachedObjIdx = -1;
    let cachedObjJson: string | undefined;
    let cachedObjMap: Map<number, string | undefined> | undefined;

    for (const key in source) {
        let idx: number | undefined;
        if (!outOfOrder && expected < keyCount && key === keys[expected]) {
            idx = expected;
            if (seenPassthrough) outOfOrder = true;
            else expected++;
        } else {
            idx = keyIndices[key];
            if (idx === undefined) {
                const c0 = key.charCodeAt(0);
                if (c0 >= 0x30 && c0 <= 0x39 && isCanonicalArrayIndex(key)) {
                    return JSON.stringify(orderObjectWithOrder(order, source));
                }
                seenPassthrough = true;
                if (passthroughKeys === undefined) passthroughKeys = [key];
                else passthroughKeys.push(key);
            } else if (!outOfOrder) {
                if (seenPassthrough || idx < expected) outOfOrder = true;
                else expected = idx + 1;
            }
        }
        if (idx !== undefined) {
            if (useBitmask) {
                if (idx < 32) m0 |= 1 << idx;
                else if (idx < 64) m1 |= 1 << (idx - 32);
                else m2 |= 1 << (idx - 64);
            } else {
                presentDeclaredCount++;
                if (idx < minDeclaredIdx) minDeclaredIdx = idx;
                if (idx > maxDeclaredIdx) maxDeclaredIdx = idx;
            }
            if (!outOfOrder) {
                const raw = source[key];
                if (raw !== undefined) {
                    const t = typeof raw;
                    let serialized: string | undefined;
                    if (t === 'string') {
                        serialized = stringifyJsonString(raw as string);
                    } else if (t === 'number') {
                        serialized = Number.isFinite(raw as number) ? '' + (raw as number) : 'null';
                    } else if (t === 'boolean') {
                        serialized = raw ? 'true' : 'false';
                    } else if (raw === null) {
                        serialized = 'null';
                    } else if (t === 'object') {
                        const nested = nestedByIndex !== null
                            && (!useBitmask || (idx < 32 ? (nMask0 & (1 << idx)) !== 0 : idx < 64 ? (nMask1 & (1 << (idx - 32))) !== 0 : (nMask2 & (1 << (idx - 64))) !== 0))
                            ? nestedByIndex[idx]
                            : undefined;
                        serialized = nested !== undefined
                            ? stringifyNestedEntry(nested, raw as object, depth + 1, key)
                            : stringifyJsonValue(raw, depth + 1, key);
                        if (cachedObjMap !== undefined) {
                            cachedObjMap.set(idx, serialized);
                        } else if (cachedObjIdx === -1) {
                            cachedObjIdx = idx;
                            cachedObjJson = serialized;
                        } else {
                            cachedObjMap = new Map<number, string | undefined>();
                            cachedObjMap.set(cachedObjIdx, cachedObjJson);
                            cachedObjMap.set(idx, serialized);
                        }
                    } else if (t === 'bigint') {
                        serialized = JSON.stringify(raw);
                    }
                    if (serialized !== undefined) {
                        if (specFirst) {
                            specOut += quotedKeyPrefixes[idx]! + serialized;
                            specFirst = false;
                        } else {
                            specOut += commaQuotedKeyPrefixes[idx]! + serialized;
                        }
                    }
                }
            }
        } else if (!outOfOrder) {
            const raw = source[key];
            if (raw !== undefined) {
                const serialized = stringifyJsonValue(raw, depth + 1, key);
                if (serialized !== undefined) {
                    const prefix = stringifyJsonString(key) + ':';
                    if (specFirst) {
                        specOut += prefix + serialized;
                        specFirst = false;
                    } else {
                        specOut += ',' + prefix + serialized;
                    }
                }
            }
        }
    }

    if (!outOfOrder) {
        return specOut + '}';
    }

    let out = '{';
    let first = true;
    const hasCachedObj = cachedObjIdx !== -1;
    if (useBitmask) {
        let word = 0;
        let mask = m0;
        while (true) {
            if (mask === 0) {
                if (word === 0) {
                    word = 1;
                    mask = m1;
                    if (mask === 0) {
                        word = 2;
                        mask = m2;
                        if (mask === 0) break;
                    }
                } else if (word === 1) {
                    word = 2;
                    mask = m2;
                    if (mask === 0) break;
                } else {
                    break;
                }
            }
            const low = mask & -mask;
            mask ^= low;
            const bitPos = 31 - Math.clz32(low);
            const index = (word << 5) + bitPos;
            let serialized: string | undefined;
            if (hasCachedObj && (cachedObjMap !== undefined ? cachedObjMap.has(index) : cachedObjIdx === index)) {
                serialized = cachedObjMap !== undefined ? cachedObjMap.get(index) : cachedObjJson;
            } else {
                const key = keys[index]!;
                const raw = source[key];
                if (raw === undefined) continue;
                const nested = nestedByIndex !== null
                    && ((word === 0 ? nMask0 : word === 1 ? nMask1 : nMask2) & low) !== 0
                    ? nestedByIndex[index]
                    : undefined;
                serialized = stringifyMemberValue(raw, nested, key, depth + 1);
            }
            if (serialized === undefined) continue;
            if (first) {
                out += quotedKeyPrefixes[index]! + serialized;
                first = false;
            } else {
                out += commaQuotedKeyPrefixes[index]! + serialized;
            }
        }
    } else {
        let visitedDeclared = 0;
        for (let index = minDeclaredIdx; index <= maxDeclaredIdx && visitedDeclared < presentDeclaredCount; index++) {
            const key = keys[index]!;
            const raw = source[key];
            if (raw === undefined) {
                if (key in source) visitedDeclared++;
                continue;
            }
            visitedDeclared++;
            let serialized: string | undefined;
            if (hasCachedObj && (cachedObjMap !== undefined ? cachedObjMap.has(index) : cachedObjIdx === index)) {
                serialized = cachedObjMap !== undefined ? cachedObjMap.get(index) : cachedObjJson;
            } else {
                const nested = nestedByIndex !== null ? nestedByIndex[index] : undefined;
                serialized = stringifyMemberValue(raw, nested, key, depth + 1);
            }
            if (serialized === undefined) continue;
            if (first) {
                out += quotedKeyPrefixes[index]! + serialized;
                first = false;
            } else {
                out += commaQuotedKeyPrefixes[index]! + serialized;
            }
        }
    }
    if (passthroughKeys !== undefined) {
        for (let i = 0; i < passthroughKeys.length; i++) {
            const key = passthroughKeys[i]!;
            const raw = source[key];
            if (raw === undefined) continue;
            const serialized = stringifyJsonValue(raw, depth + 1, key);
            if (serialized === undefined) continue;
            const prefix = stringifyJsonString(key) + ':';
            if (first) {
                out += prefix + serialized;
                first = false;
            } else {
                out += ',' + prefix + serialized;
            }
        }
    }
    return out + '}';
}

function stringifyObjectArrayWithOrder(order: DeclaredOrder, source: readonly unknown[], depth: number): string {
    const len = source.length;
    if (len === 0) return '[]';
    let out = '[';
    for (let index = 0; index < len; index++) {
        const item = source[index];
        let elem: string | undefined;
        if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
            elem = stringifyObjectWithOrder(order, item as Record<string, unknown>, depth + 1);
        } else {
            elem = stringifyJsonValue(item, depth + 1, String(index));
        }
        out += index === 0 ? (elem ?? 'null') : ',' + (elem ?? 'null');
    }
    return out + ']';
}

function stringifyArrayWithInner(inner: NonNullable<InnerSchema>, source: readonly unknown[], depth: number): string {
    if (inner.kind === 'object') {
        const order = declaredOrder(inner.schema);
        return order ? stringifyObjectArrayWithOrder(order, source, depth) : (stringifyJsonValue(source, depth, '') ?? '[]');
    }
    const len = source.length;
    if (len === 0) return '[]';
    const elementInner = innerObjectOrArraySchema(inner.schema);
    if (!elementInner) return stringifyJsonValue(source, depth, '') ?? '[]';
    let out = '[';
    for (let index = 0; index < len; index++) {
        const item = source[index];
        const elem = Array.isArray(item)
            ? stringifyArrayWithInner(elementInner, item, depth + 1)
            : stringifyJsonValue(item, depth + 1, String(index));
        out += index === 0 ? (elem ?? 'null') : ',' + (elem ?? 'null');
    }
    return out + ']';
}

/**
 * Single-pass deterministic JSON emitter matching `JSON.stringify(orderAsDeclared(schema, value))`
 * byte-for-byte without allocating intermediate cloned objects or arrays.
 */
export function stringifyAsDeclared(schema: object, value: unknown): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    const inner = innerObjectOrArraySchema(schema);
    if (!inner) return JSON.stringify(value);
    if (inner.kind === 'array') {
        if (!Array.isArray(value)) return JSON.stringify(value);
        const elementInner = innerObjectOrArraySchema(inner.schema);
        return elementInner ? stringifyArrayWithInner(elementInner, value, 0) : JSON.stringify(value);
    }
    if (Array.isArray(value)) return JSON.stringify(value);
    const order = declaredOrder(inner.schema);
    return order ? stringifyObjectWithOrder(order, value as Record<string, unknown>, 0) : JSON.stringify(value);
}

const FAST_RESPONSE_INVALID = Symbol('fast-response-invalid');
type FastResponseValidator = (value: unknown) => unknown;

type FastFieldKind =
    | 0 // generic validator function
    | 1 // any string (no length bounds)
    | 2 // finite number (no bounds)
    | 3 // boolean
    | 4 // unknown/any (identity)
    | 5; // nullable any string

type CompiledResponseField = Readonly<{
    key: string;
    optional: boolean;
    kind: FastFieldKind;
    validate: FastResponseValidator;
}>;

function classifyFastFieldKind(schema: object): FastFieldKind {
    const def = readDefinition(schema);
    if (!def) return 0;
    const type = def.type;
    const hasChecks = Array.isArray(def.checks) && def.checks.length > 0;
    if (type === 'optional' || type === 'readonly') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return 0;
        return classifyFastFieldKind(def.innerType);
    }
    if (type === 'string' && !hasChecks) return 1;
    if (type === 'number' && !hasChecks) return 2;
    if (type === 'boolean' && !hasChecks) return 3;
    if ((type === 'unknown' || type === 'any') && !hasChecks) return 4;
    if (type === 'nullable' && !hasChecks && def.innerType !== null && typeof def.innerType === 'object') {
        const innerDef = readDefinition(def.innerType);
        if (innerDef && innerDef.type === 'string' && !(Array.isArray(innerDef.checks) && innerDef.checks.length > 0)) {
            return 5;
        }
    }
    return 0;
}

function tryExtractObjectDiscriminator(
    options: readonly unknown[],
): Readonly<{ key: string; armValues: readonly (string | number | boolean | null)[] }> | null {
    if (options.length < 2) return null;
    const first = options[0];
    if (first === null || typeof first !== 'object') return null;
    const firstDef = readDefinition(first);
    if (!firstDef || firstDef.type !== 'object' || firstDef.shape === null || typeof firstDef.shape !== 'object') {
        return null;
    }
    const firstShape = firstDef.shape as Record<string, unknown>;
    const candidateKeys = Object.keys(firstShape);
    for (let k = 0; k < candidateKeys.length; k += 1) {
        const key = candidateKeys[k]!;
        const armValues: (string | number | boolean | null)[] = [];
        const seen = new Set<string | number | boolean | null>();
        let valid = true;
        for (let i = 0; i < options.length; i += 1) {
            const opt = options[i];
            if (opt === null || typeof opt !== 'object') { valid = false; break; }
            const optDef = readDefinition(opt);
            if (!optDef || optDef.type !== 'object' || optDef.shape === null || typeof optDef.shape !== 'object') {
                valid = false;
                break;
            }
            const field = (optDef.shape as Record<string, unknown>)[key];
            if (field === null || typeof field !== 'object') { valid = false; break; }
            const fieldDef = readDefinition(field);
            if (
                !fieldDef
                || fieldDef.type !== 'literal'
                || (Array.isArray(fieldDef.checks) && fieldDef.checks.length > 0)
                || !Array.isArray(fieldDef.values)
                || fieldDef.values.length !== 1
            ) {
                valid = false;
                break;
            }
            const lit = fieldDef.values[0];
            if (
                (lit !== null && typeof lit !== 'string' && typeof lit !== 'number' && typeof lit !== 'boolean')
                || (typeof lit === 'number' && Number.isNaN(lit))
                || seen.has(lit)
            ) {
                valid = false;
                break;
            }
            seen.add(lit);
            armValues.push(lit);
        }
        if (valid) return { key, armValues };
    }
    return null;
}

type FastCheckFn = (value: unknown) => unknown;

function compileZodCheckFn(check: unknown): FastCheckFn | null {
    if (check === null || typeof check !== 'object') return null;
    const cZod = Reflect.get(check, '_zod');
    const cDef = cZod !== null && typeof cZod === 'object' ? Reflect.get(cZod, 'def') : undefined;
    if (cDef === null || typeof cDef !== 'object') return null;
    const kind = Reflect.get(cDef, 'check');
    if (kind === 'meta') {
        return (v) => v;
    }
    if (kind === 'overwrite') {
        const tx = Reflect.get(cDef, 'tx');
        if (typeof tx !== 'function') return null;
        const transform = tx as (val: unknown) => unknown;
        return (v) => transform(v);
    }
    if (kind === 'custom') {
        const runCheck = Reflect.get(cZod as object, 'check');
        if (typeof runCheck !== 'function') return null;
        const fn = runCheck as (payload: { value: unknown; issues: unknown[] }) => unknown;
        return (v) => {
            const payload = { value: v, issues: [] as unknown[] };
            const res = fn(payload);
            if (res instanceof Promise || payload.issues.length > 0) return FAST_RESPONSE_INVALID;
            return payload.value;
        };
    }
    if (kind === 'length_equals') {
        const expectedLen = Reflect.get(cDef, 'length');
        if (typeof expectedLen !== 'number' || !Number.isFinite(expectedLen) || expectedLen < 0) return null;
        return (v) => (typeof v === 'string' || Array.isArray(v)) && v.length === expectedLen ? v : FAST_RESPONSE_INVALID;
    }
    if (kind === 'string_format' && Reflect.get(cDef, 'format') === 'regex') {
        const pattern = Reflect.get(cDef, 'pattern');
        if (!(pattern instanceof RegExp)) return null;
        const resetIndex = pattern.global || pattern.sticky;
        return (v) => {
            if (typeof v !== 'string') return FAST_RESPONSE_INVALID;
            if (resetIndex) pattern.lastIndex = 0;
            return pattern.test(v) ? v : FAST_RESPONSE_INVALID;
        };
    }
    if (kind === 'min_length') {
        const minimum = Reflect.get(cDef, 'minimum');
        if (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0) return null;
        return (v) => (typeof v === 'string' || Array.isArray(v)) && v.length >= minimum ? v : FAST_RESPONSE_INVALID;
    }
    if (kind === 'max_length') {
        const maximum = Reflect.get(cDef, 'maximum');
        if (typeof maximum !== 'number' || !Number.isFinite(maximum) || maximum < 0) return null;
        return (v) => (typeof v === 'string' || Array.isArray(v)) && v.length <= maximum ? v : FAST_RESPONSE_INVALID;
    }
    return null;
}

function compileGenericChecks(checks: unknown): FastCheckFn | null {
    if (checks === undefined) return (v) => v;
    if (!Array.isArray(checks) || checks.length === 0) return (v) => v;
    const compiled: FastCheckFn[] = [];
    for (let i = 0; i < checks.length; i += 1) {
        const fn = compileZodCheckFn(checks[i]);
        if (fn === null) return null;
        compiled.push(fn);
    }
    if (compiled.length === 1) return compiled[0]!;
    const count = compiled.length;
    return (v) => {
        let cur = v;
        for (let i = 0; i < count; i += 1) {
            cur = compiled[i]!(cur);
            if (cur === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
        }
        return cur;
    };
}

function createLeafZodFallbackValidator(schema: object): FastResponseValidator | null {
    const concrete = resolveConcreteZodSchema(schema);
    if (!(concrete instanceof core.$ZodType)) return null;
    return (v) => {
        const parsed = core.safeParse(concrete, v);
        return parsed.error ? FAST_RESPONSE_INVALID : parsed.data;
    };
}

function extractSimpleLengthBounds(def: Record<string, unknown>): { min: number; max: number } | null {
    const checks = def.checks;
    if (checks === undefined) return { min: 0, max: Infinity };
    if (!Array.isArray(checks)) return null;
    let min = 0;
    let max = Infinity;
    for (let i = 0; i < checks.length; i += 1) {
        const check = checks[i];
        if (check === null || typeof check !== 'object') return null;
        const cZod = Reflect.get(check, '_zod');
        const cDef = cZod !== null && typeof cZod === 'object' ? Reflect.get(cZod, 'def') : undefined;
        if (cDef === null || typeof cDef !== 'object') return null;
        const kind = Reflect.get(cDef, 'check');
        if (kind === 'min_length') {
            const minimum = Reflect.get(cDef, 'minimum');
            if (typeof minimum !== 'number' || !Number.isFinite(minimum) || minimum < 0) return null;
            if (minimum > min) min = minimum;
        } else if (kind === 'max_length') {
            const maximum = Reflect.get(cDef, 'maximum');
            if (typeof maximum !== 'number' || !Number.isFinite(maximum) || maximum < 0) return null;
            if (maximum < max) max = maximum;
        } else {
            return null;
        }
    }
    return { min, max };
}

function extractSimpleNumberBounds(def: Record<string, unknown>): {
    safeInt: boolean;
    min: number;
    minInclusive: boolean;
    max: number;
    maxInclusive: boolean;
} | null {
    const checks = def.checks;
    let safeInt = false;
    let min = -Infinity;
    let minInclusive = true;
    let max = Infinity;
    let maxInclusive = true;
    if (checks === undefined) return { safeInt, min, minInclusive, max, maxInclusive };
    if (!Array.isArray(checks)) return null;
    for (let i = 0; i < checks.length; i += 1) {
        const check = checks[i];
        if (check === null || typeof check !== 'object') return null;
        const cZod = Reflect.get(check, '_zod');
        const cDef = cZod !== null && typeof cZod === 'object' ? Reflect.get(cZod, 'def') : undefined;
        if (cDef === null || typeof cDef !== 'object') return null;
        const kind = Reflect.get(cDef, 'check');
        if (kind === 'number_format') {
            if (Reflect.get(cDef, 'format') !== 'safeint') return null;
            safeInt = true;
        } else if (kind === 'greater_than') {
            const bound = Reflect.get(cDef, 'value');
            const inclusive = Reflect.get(cDef, 'inclusive');
            if (typeof bound !== 'number' || !Number.isFinite(bound) || typeof inclusive !== 'boolean') return null;
            if (bound > min || (bound === min && !inclusive)) {
                min = bound;
                minInclusive = inclusive;
            }
        } else if (kind === 'less_than') {
            const bound = Reflect.get(cDef, 'value');
            const inclusive = Reflect.get(cDef, 'inclusive');
            if (typeof bound !== 'number' || !Number.isFinite(bound) || typeof inclusive !== 'boolean') return null;
            if (bound < max || (bound === max && !inclusive)) {
                max = bound;
                maxInclusive = inclusive;
            }
        } else {
            return null;
        }
    }
    return { safeInt, min, minInclusive, max, maxInclusive };
}

/**
 * Compile a zero-Zod, fail-closed validator for eligible response schemas (objects, arrays,
 * primitives, literals, enums, optional/nullable/readonly wrappers with no transforms/refines).
 * Any unsupported schema node returns null at compile time; any runtime mismatch returns
 * FAST_RESPONSE_INVALID so the serializer falls back to core.safeParse.
 */
function tryCompileFastResponseValidator(schema: object, depth = 0): FastResponseValidator | null {
    if (depth > 16) return null;
    const def = readDefinition(schema);
    if (!def) return null;
    const type = def.type;
    const hasChecks = Array.isArray(def.checks) && def.checks.length > 0;

    if (type === 'string') {
        const bounds = extractSimpleLengthBounds(def);
        if (bounds !== null) {
            const { min, max } = bounds;
            if (min === 0 && max === Infinity) {
                return (v) => (typeof v === 'string' ? v : FAST_RESPONSE_INVALID);
            }
            return (v) => (typeof v === 'string' && v.length >= min && v.length <= max ? v : FAST_RESPONSE_INVALID);
        }
        const checkRunner = compileGenericChecks(def.checks);
        if (checkRunner === null) return null;
        return (v) => {
            if (typeof v !== 'string') return FAST_RESPONSE_INVALID;
            const checked = checkRunner(v);
            return typeof checked === 'string' ? checked : FAST_RESPONSE_INVALID;
        };
    }

    if (type === 'number') {
        const bounds = extractSimpleNumberBounds(def);
        if (bounds === null) return null;
        const { safeInt, min, minInclusive, max, maxInclusive } = bounds;
        if (!safeInt && min === -Infinity && max === Infinity) {
            return (v) => (typeof v === 'number' && Number.isFinite(v) ? v : FAST_RESPONSE_INVALID);
        }
        return (v) => {
            if (typeof v !== 'number') return FAST_RESPONSE_INVALID;
            if (safeInt ? !Number.isSafeInteger(v) : !Number.isFinite(v)) return FAST_RESPONSE_INVALID;
            if (min !== -Infinity && (minInclusive ? v < min : v <= min)) return FAST_RESPONSE_INVALID;
            if (max !== Infinity && (maxInclusive ? v > max : v >= max)) return FAST_RESPONSE_INVALID;
            return v;
        };
    }

    if (type === 'boolean') {
        if (hasChecks) return null;
        return (v) => (typeof v === 'boolean' ? v : FAST_RESPONSE_INVALID);
    }

    if (type === 'null') {
        if (hasChecks) return null;
        return (v) => (v === null ? null : FAST_RESPONSE_INVALID);
    }

    if (type === 'undefined') {
        if (hasChecks) return null;
        return (v) => (v === undefined ? undefined : FAST_RESPONSE_INVALID);
    }

    if (type === 'unknown' || type === 'any') {
        if (hasChecks) return null;
        return (v) => v;
    }

    if (type === 'never') {
        if (hasChecks) return null;
        return () => FAST_RESPONSE_INVALID;
    }

    if (type === 'lazy') {
        if (hasChecks || typeof def.getter !== 'function') return null;
        const getter = def.getter as () => unknown;
        const target = getter();
        if (target === null || typeof target !== 'object') return null;
        return tryCompileFastResponseValidator(target, depth + 1);
    }

    if (type === 'pipe') {
        if (hasChecks || def.in === null || typeof def.in !== 'object' || def.out === null || typeof def.out !== 'object') {
            return null;
        }
        const inValidator = tryCompileFastResponseValidator(def.in, depth + 1);
        if (inValidator === null) return null;
        const outDef = readDefinition(def.out);
        if (!outDef) return null;
        const outHasChecks = Array.isArray(outDef.checks) && outDef.checks.length > 0;
        if (
            outDef.type === 'transform'
            && !outHasChecks
            && typeof outDef.transform === 'function'
            && (outDef.transform as (...args: unknown[]) => unknown).length <= 1
        ) {
            const transform = outDef.transform as (val: unknown) => unknown;
            return (v) => {
                const parsedIn = inValidator(v);
                if (parsedIn === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                const transformed = transform(parsedIn);
                return transformed instanceof Promise ? FAST_RESPONSE_INVALID : transformed;
            };
        }
        const outValidator = tryCompileFastResponseValidator(def.out, depth + 1)
            ?? createLeafZodFallbackValidator(def.out);
        if (outValidator === null) return null;
        return (v) => {
            const parsedIn = inValidator(v);
            if (parsedIn === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
            return outValidator(parsedIn);
        };
    }

    if (type === 'record') {
        if (hasChecks || def.keyType === null || typeof def.keyType !== 'object' || def.valueType === null || typeof def.valueType !== 'object') {
            return null;
        }
        const keyValidator = tryCompileFastResponseValidator(def.keyType, depth + 1);
        const valueValidator = tryCompileFastResponseValidator(def.valueType, depth + 1);
        if (keyValidator === null || valueValidator === null) return null;
        return (v) => {
            if (v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
            if (!isSafeFlatObjectPrototype(Object.getPrototypeOf(v))) return FAST_RESPONSE_INVALID;
            const record = v as Record<string, unknown>;
            let out: Record<string, unknown> | undefined;
            for (const key in record) {
                if (keyValidator(key) === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                const raw = record[key];
                const validated = valueValidator(raw);
                if (validated === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                if (validated !== raw) {
                    if (out === undefined) out = { ...record };
                    out[key] = validated;
                }
            }
            return out ?? record;
        };
    }

    if (type === 'union') {
        const unionChecks = hasChecks ? compileGenericChecks(def.checks) : null;
        if ((hasChecks && unionChecks === null) || !Array.isArray(def.options) || def.options.length === 0 || def.options.length > 32) {
            return null;
        }
        const options = def.options as unknown[];
        const armValidators: FastResponseValidator[] = new Array(options.length);
        for (let i = 0; i < options.length; i += 1) {
            const opt = options[i];
            if (opt === null || typeof opt !== 'object') return null;
            const compiled = tryCompileFastResponseValidator(opt, depth + 1)
                ?? createLeafZodFallbackValidator(opt);
            if (compiled === null) return null;
            armValidators[i] = compiled;
        }
        const disc = tryExtractObjectDiscriminator(options);
        if (disc !== null) {
            const discKey = disc.key;
            const byTag = new Map<unknown, FastResponseValidator>();
            for (let i = 0; i < armValidators.length; i += 1) {
                byTag.set(disc.armValues[i]!, armValidators[i]!);
            }
            return unionChecks === null
                ? (v) => {
                    if (v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
                    const arm = byTag.get((v as Record<string, unknown>)[discKey]);
                    return arm !== undefined ? arm(v) : FAST_RESPONSE_INVALID;
                }
                : (v) => {
                    if (v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
                    const arm = byTag.get((v as Record<string, unknown>)[discKey]);
                    if (arm === undefined) return FAST_RESPONSE_INVALID;
                    const validated = arm(v);
                    return validated === FAST_RESPONSE_INVALID ? FAST_RESPONSE_INVALID : unionChecks(validated);
                };
        }
        const armCount = armValidators.length;
        return unionChecks === null
            ? (v) => {
                for (let i = 0; i < armCount; i += 1) {
                    const validated = armValidators[i]!(v);
                    if (validated !== FAST_RESPONSE_INVALID) return validated;
                }
                return FAST_RESPONSE_INVALID;
            }
            : (v) => {
                for (let i = 0; i < armCount; i += 1) {
                    const validated = armValidators[i]!(v);
                    if (validated !== FAST_RESPONSE_INVALID) return unionChecks(validated);
                }
                return FAST_RESPONSE_INVALID;
            };
    }

    if (type === 'literal') {
        if (hasChecks || !Array.isArray(def.values) || def.values.length === 0) return null;
        const literals = def.values as unknown[];
        for (let i = 0; i < literals.length; i += 1) {
            const lit = literals[i];
            if (
                lit !== null
                && typeof lit !== 'string'
                && typeof lit !== 'number'
                && typeof lit !== 'boolean'
            ) {
                return null;
            }
            if (typeof lit === 'number' && Number.isNaN(lit)) return null;
        }
        if (literals.length === 1) {
            const expected = literals[0];
            return (v) => (v === expected ? v : FAST_RESPONSE_INVALID);
        }
        const allowed = new Set<unknown>(literals);
        return (v) => (allowed.has(v) ? v : FAST_RESPONSE_INVALID);
    }

    if (type === 'enum') {
        if (hasChecks || def.entries === null || typeof def.entries !== 'object') return null;
        const values = Object.values(def.entries as Record<string, unknown>);
        if (values.length === 0) return null;
        for (let i = 0; i < values.length; i += 1) {
            const entry = values[i];
            if (typeof entry !== 'string' && typeof entry !== 'number') return null;
        }
        const allowed = new Set<unknown>(values);
        return (v) => (allowed.has(v) ? v : FAST_RESPONSE_INVALID);
    }

    if (type === 'optional') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        const inner = tryCompileFastResponseValidator(def.innerType, depth + 1)
            ?? createLeafZodFallbackValidator(def.innerType);
        if (inner === null) return null;
        return (v) => (v === undefined ? undefined : inner(v));
    }

    if (type === 'nullable') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        const inner = tryCompileFastResponseValidator(def.innerType, depth + 1)
            ?? createLeafZodFallbackValidator(def.innerType);
        if (inner === null) return null;
        return (v) => (v === null ? null : inner(v));
    }

    if (type === 'readonly') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        return tryCompileFastResponseValidator(def.innerType, depth + 1);
    }

    if (type === 'default') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        const inner = tryCompileFastResponseValidator(def.innerType, depth + 1)
            ?? createLeafZodFallbackValidator(def.innerType);
        const fallback = createLeafZodFallbackValidator(schema);
        if (inner === null || fallback === null) return null;
        return (v) => (v === undefined ? fallback(undefined) : inner(v));
    }

    if (type === 'array') {
        const bounds = extractSimpleLengthBounds(def);
        const arrayChecks = bounds === null ? compileGenericChecks(def.checks) : null;
        if ((bounds === null && arrayChecks === null) || def.element === null || typeof def.element !== 'object') return null;
        const elementValidator = tryCompileFastResponseValidator(def.element, depth + 1)
            ?? createLeafZodFallbackValidator(def.element);
        if (elementValidator === null) return null;
        const min = bounds?.min ?? 0;
        const max = bounds?.max ?? Infinity;
        return (v) => {
            if (!Array.isArray(v)) return FAST_RESPONSE_INVALID;
            const len = v.length;
            if (len < min || len > max) return FAST_RESPONSE_INVALID;
            let copy: unknown[] | undefined;
            for (let i = 0; i < len; i += 1) {
                const item = v[i];
                const validated = elementValidator(item);
                if (validated === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                if (validated !== item) {
                    if (copy === undefined) copy = v.slice();
                    copy[i] = validated;
                }
            }
            const result = copy ?? v;
            return arrayChecks === null ? result : arrayChecks(result);
        };
    }

    if (type === 'object') {
        const objectChecks = hasChecks ? compileGenericChecks(def.checks) : null;
        if (hasChecks && objectChecks === null) return null;
        let mode: 'strip' | 'strict' | 'loose';
        if (def.catchall === undefined) {
            mode = 'strip';
        } else if (typeof def.catchall === 'object' && def.catchall !== null) {
            const catchallType = readDefinition(def.catchall)?.type;
            if (catchallType === 'never') mode = 'strict';
            else if (catchallType === 'unknown') mode = 'loose';
            else return null;
        } else {
            return null;
        }
        const shape = def.shape;
        if (shape === null || typeof shape !== 'object') return null;
        const shapeRecord = shape as Record<string, unknown>;
        const keys = Object.keys(shapeRecord);
        const keyCount = keys.length;
        const keyIndices = Object.create(null) as Record<string, number>;
        const fields: CompiledResponseField[] = new Array(keyCount);
        let defaultFieldIndices: number[] | null = null;
        let requiredCount = 0;
        for (let i = 0; i < keyCount; i += 1) {
            const key = keys[i]!;
            const fieldSchema = shapeRecord[key];
            if (fieldSchema === null || typeof fieldSchema !== 'object') return null;
            const fieldDef = readDefinition(fieldSchema);
            if (!fieldDef) return null;
            const fieldType = fieldDef.type;
            if (fieldType === 'prefault' || fieldType === 'catch') {
                return null;
            }
            const isDefault = fieldType === 'default';
            const optional = fieldType === 'optional' || isDefault;
            if (isDefault) {
                (defaultFieldIndices ??= []).push(i);
            } else if (!optional) {
                requiredCount += 1;
            }
            const validate = tryCompileFastResponseValidator(fieldSchema, depth + 1)
                ?? createLeafZodFallbackValidator(fieldSchema);
            if (validate === null) return null;
            const kind = isDefault ? 0 : classifyFastFieldKind(fieldSchema);
            keyIndices[key] = i;
            fields[i] = { key, optional, kind, validate };
        }
        return (v) => {
            if (v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
            if (!isSafeFlatObjectPrototype(Object.getPrototypeOf(v))) return FAST_RESPONSE_INVALID;
            const record = v as Record<string, unknown>;
            let expected = 0;
            let seenPassthrough = false;
            let needsRebuild = false;
            let seenRequired = 0;
            let singleChangedKey: string | undefined;
            let singleChangedVal: unknown;
            let changedMap: Map<string, unknown> | undefined;

            for (const key in record) {
                let idx: number | undefined;
                if (!needsRebuild && expected < keyCount && key === keys[expected]) {
                    idx = expected;
                    if (seenPassthrough) needsRebuild = true;
                    else expected++;
                } else {
                    idx = keyIndices[key];
                    if (idx === undefined) {
                        if (mode === 'strict') return FAST_RESPONSE_INVALID;
                        seenPassthrough = true;
                        if (mode === 'strip') needsRebuild = true;
                        continue;
                    }
                    if (!needsRebuild) {
                        if (seenPassthrough || idx < expected) needsRebuild = true;
                        else expected = idx + 1;
                    }
                }
                const field = fields[idx]!;
                const raw = record[key];
                if (raw === undefined) {
                    if (!field.optional) return FAST_RESPONSE_INVALID;
                    continue;
                }
                if (!field.optional) seenRequired += 1;
                let validated: unknown;
                const kind = field.kind;
                if (kind === 1) {
                    if (typeof raw !== 'string') return FAST_RESPONSE_INVALID;
                    validated = raw;
                } else if (kind === 2) {
                    if (typeof raw !== 'number' || !Number.isFinite(raw)) return FAST_RESPONSE_INVALID;
                    validated = raw;
                } else if (kind === 3) {
                    if (typeof raw !== 'boolean') return FAST_RESPONSE_INVALID;
                    validated = raw;
                } else if (kind === 4) {
                    validated = raw;
                } else if (kind === 5) {
                    if (raw !== null && typeof raw !== 'string') return FAST_RESPONSE_INVALID;
                    validated = raw;
                } else {
                    validated = field.validate(raw);
                    if (validated === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                }
                if (validated !== raw) {
                    if (changedMap !== undefined) {
                        changedMap.set(key, validated);
                    } else if (singleChangedKey === undefined) {
                        singleChangedKey = key;
                        singleChangedVal = validated;
                    } else {
                        changedMap = new Map<string, unknown>();
                        changedMap.set(singleChangedKey, singleChangedVal);
                        changedMap.set(key, validated);
                    }
                }
            }
            if (seenRequired !== requiredCount) return FAST_RESPONSE_INVALID;
            if (defaultFieldIndices !== null) {
                for (let i = 0; i < defaultFieldIndices.length; i += 1) {
                    const field = fields[defaultFieldIndices[i]!]!;
                    if (record[field.key] === undefined) {
                        const materialized = field.validate(undefined);
                        if (materialized === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                        needsRebuild = true;
                        if (changedMap !== undefined) {
                            changedMap.set(field.key, materialized);
                        } else if (singleChangedKey === undefined) {
                            singleChangedKey = field.key;
                            singleChangedVal = materialized;
                        } else {
                            changedMap = new Map<string, unknown>();
                            changedMap.set(singleChangedKey, singleChangedVal);
                            changedMap.set(field.key, materialized);
                        }
                    }
                }
            }

            let result: Record<string, unknown>;
            if (!needsRebuild && singleChangedKey === undefined) {
                result = record;
            } else {
                const out: Record<string, unknown> = {};
                if (!needsRebuild) {
                    for (const key in record) {
                        out[key] = changedMap !== undefined
                            ? (changedMap.has(key) ? changedMap.get(key) : record[key])
                            : (key === singleChangedKey ? singleChangedVal : record[key]);
                    }
                } else {
                    for (let i = 0; i < keyCount; i += 1) {
                        const key = keys[i]!;
                        const raw = record[key];
                        const hasChanged = changedMap !== undefined ? changedMap.has(key) : key === singleChangedKey;
                        if (hasChanged) {
                            out[key] = changedMap !== undefined ? changedMap.get(key) : singleChangedVal;
                        } else if (raw !== undefined || (key in record && Object.hasOwn(record, key))) {
                            out[key] = raw;
                        }
                    }
                    if (mode === 'loose' && seenPassthrough) {
                        for (const key in record) {
                            if (keyIndices[key] === undefined) {
                                out[key] = record[key];
                            }
                        }
                    }
                }
                result = out;
            }
            return objectChecks === null ? result : objectChecks(result);
        };
    }

    return null;
}

const FAST_RESPONSE_OMIT = Symbol('fast-response-omit');
type FastResponseSerializerResult = string | typeof FAST_RESPONSE_INVALID | typeof FAST_RESPONSE_OMIT;
type FastResponseSerializer = (value: unknown, depth: number, key: string) => FastResponseSerializerResult;

type SerializerFieldKind =
    | 0 // generic serialize function
    | 1 // unconstrained string
    | 2 // unconstrained finite number
    | 3 // boolean
    | 4 // unknown/any
    | 5 // nullable unconstrained string
    | 6 // non-negative safe integer (int().gte(0))
    | 7 // non-empty string (minLength(1))
    | 8 // single literal
    | 9; // enum / multi-literal map

type CompiledSerializerField = Readonly<{
    key: string;
    quotedPrefix: string;
    commaQuotedPrefix: string;
    optional: boolean;
    isDefault: boolean;
    kind: SerializerFieldKind;
    literalValue: unknown;
    literalJson: string;
    enumMap: ReadonlyMap<unknown, string> | null;
    serialize: FastResponseSerializer;
}>;

function classifySerializerFieldSpec(schema: object): Readonly<{
    kind: SerializerFieldKind;
    literalValue: unknown;
    literalJson: string;
    enumMap: ReadonlyMap<unknown, string> | null;
}> {
    const empty = { kind: 0 as SerializerFieldKind, literalValue: undefined, literalJson: '', enumMap: null };
    let current: object = schema;
    let nullable = false;
    for (let d = 0; d < 8; d += 1) {
        const def = readDefinition(current);
        if (!def) return empty;
        const type = def.type;
        const hasChecks = Array.isArray(def.checks) && def.checks.length > 0;
        if (type === 'optional' || type === 'readonly') {
            if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return empty;
            current = def.innerType;
            continue;
        }
        if (type === 'nullable') {
            if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return empty;
            nullable = true;
            current = def.innerType;
            continue;
        }
        if (type === 'string') {
            const bounds = extractSimpleLengthBounds(def);
            if (bounds === null) return empty;
            if (bounds.min === 0 && bounds.max === Infinity) return { ...empty, kind: nullable ? 5 : 1 };
            if (!nullable && bounds.min === 1 && bounds.max === Infinity) return { ...empty, kind: 7 };
            return empty;
        }
        if (type === 'number' && !nullable) {
            const bounds = extractSimpleNumberBounds(def);
            if (bounds === null) return empty;
            if (!bounds.safeInt && bounds.min === -Infinity && bounds.max === Infinity) return { ...empty, kind: 2 };
            if (bounds.safeInt && bounds.min === 0 && bounds.minInclusive && bounds.max === Infinity) return { ...empty, kind: 6 };
            return empty;
        }
        if (type === 'boolean' && !hasChecks && !nullable) return { ...empty, kind: 3 };
        if ((type === 'unknown' || type === 'any') && !hasChecks) return { ...empty, kind: 4 };
        if (type === 'literal' && !hasChecks && !nullable && Array.isArray(def.values) && def.values.length === 1) {
            const lit = (def.values as unknown[])[0];
            if (lit !== null && typeof lit !== 'string' && typeof lit !== 'number' && typeof lit !== 'boolean') return empty;
            if (typeof lit === 'number' && Number.isNaN(lit)) return empty;
            return { ...empty, kind: 8, literalValue: lit, literalJson: JSON.stringify(lit) };
        }
        if (type === 'enum' && !hasChecks && !nullable && def.entries !== null && typeof def.entries === 'object') {
            const values = Object.values(def.entries as Record<string, unknown>);
            if (values.length === 0) return empty;
            const map = new Map<unknown, string>();
            for (let i = 0; i < values.length; i += 1) {
                const entry = values[i];
                if (typeof entry !== 'string' && typeof entry !== 'number') return empty;
                map.set(entry, JSON.stringify(entry));
            }
            return { ...empty, kind: 9, enumMap: map };
        }
        return empty;
    }
    return empty;
}

function createLeafZodFallbackSerializer(schema: object): FastResponseSerializer | null {
    const concrete = resolveConcreteZodSchema(schema);
    if (!(concrete instanceof core.$ZodType)) return null;
    return (v, d, k) => {
        const parsed = core.safeParse(concrete, v);
        if (parsed.error) return FAST_RESPONSE_INVALID;
        const s = stringifyJsonValue(parsed.data, d, k);
        return s === undefined ? FAST_RESPONSE_OMIT : s;
    };
}

function tryCompileDirectObjectSerializer(
    mode: 'strip' | 'strict',
    fields: readonly CompiledSerializerField[],
): FastResponseSerializer | null {
    const isStrict = mode === 'strict';
    const keyCount = fields.length;
    const paramNames: string[] = [
        'INVALID', 'OMIT', 'getProto', 'objProto', 'isSafeProto',
        'hasOwn', 'isFiniteNum', 'isSafeInt', 'str', 'val',
    ];
    const paramValues: unknown[] = [
        FAST_RESPONSE_INVALID,
        FAST_RESPONSE_OMIT,
        Object.getPrototypeOf,
        Object.prototype,
        isSafeFlatObjectPrototype,
        Object.hasOwn,
        Number.isFinite,
        Number.isSafeInteger,
        stringifyJsonString,
        stringifyJsonValue,
    ];

    let requiredCount = 0;
    let hasOptional = false;
    for (let i = 0; i < keyCount; i += 1) {
        if (fields[i]!.optional) hasOptional = true;
        else requiredCount += 1;
    }

    const lines: string[] = [
        'if (d > 64 || v === null || typeof v !== "object" || Array.isArray(v)) return INVALID;',
        'const proto = getProto(v);',
        'if (proto !== objProto && proto !== null && !isSafeProto(proto)) return INVALID;',
        'if (typeof v.toJSON === "function") return INVALID;',
        'let out = "{";',
        'let first = true;',
        'let f, s;',
    ];
    if (isStrict) {
        lines.push(hasOptional ? `let pd = ${requiredCount};` : `const pd = ${requiredCount};`);
    }

    let guaranteedEmitted = false;
    for (let i = 0; i < keyCount; i += 1) {
        const field = fields[i]!;
        const kLit = JSON.stringify(field.key);
        const qpLit = JSON.stringify(field.quotedPrefix);
        const cqpLit = JSON.stringify(field.commaQuotedPrefix);
        const emitLine = guaranteedEmitted
            ? `out += ${cqpLit} + s;`
            : `if (first) { out += ${qpLit} + s; first = false; } else { out += ${cqpLit} + s; }`;

        lines.push(`f = v[${kLit}];`);
        if (field.optional) {
            lines.push('if (f !== undefined) {');
            if (isStrict) lines.push('pd += 1;');
        } else {
            lines.push('if (f === undefined) return INVALID;');
        }

        const k = field.kind;
        if (k === 1) {
            lines.push('if (typeof f !== "string") return INVALID;');
            lines.push('s = str(f);');
            lines.push(emitLine);
        } else if (k === 2) {
            lines.push('if (typeof f !== "number" || !isFiniteNum(f)) return INVALID;');
            lines.push('s = "" + f;');
            lines.push(emitLine);
        } else if (k === 3) {
            lines.push('if (typeof f !== "boolean") return INVALID;');
            lines.push('s = f ? "true" : "false";');
            lines.push(emitLine);
        } else if (k === 4) {
            lines.push(`s = val(f, d + 1, ${kLit});`);
            lines.push(`if (s !== undefined) { ${emitLine} }`);
        } else if (k === 5) {
            lines.push('if (f === null) s = "null"; else if (typeof f === "string") s = str(f); else return INVALID;');
            lines.push(emitLine);
        } else if (k === 6) {
            lines.push('if (typeof f !== "number" || f < 0 || !isSafeInt(f)) return INVALID;');
            lines.push('s = "" + f;');
            lines.push(emitLine);
        } else if (k === 7) {
            lines.push('if (typeof f !== "string" || f.length === 0) return INVALID;');
            lines.push('s = str(f);');
            lines.push(emitLine);
        } else if (k === 8) {
            const litCode = JSON.stringify(field.literalValue);
            lines.push(`if (f !== ${litCode}) return INVALID;`);
            if (guaranteedEmitted) {
                lines.push(`out += ${JSON.stringify(field.commaQuotedPrefix + field.literalJson)};`);
            } else {
                lines.push(`if (first) { out += ${JSON.stringify(field.quotedPrefix + field.literalJson)}; first = false; } else { out += ${JSON.stringify(field.commaQuotedPrefix + field.literalJson)}; }`);
            }
        } else if (k === 9) {
            const enumMap = field.enumMap!;
            if (enumMap.size <= 32) {
                const cases: string[] = [];
                for (const [ev, ej] of enumMap.entries()) {
                    cases.push(`case ${JSON.stringify(ev)}: s = ${JSON.stringify(ej)}; break;`);
                }
                lines.push(`switch (f) { ${cases.join(" ")} default: return INVALID; }`);
            } else {
                const eName = `e${i}`;
                paramNames.push(eName);
                paramValues.push(enumMap);
                lines.push(`s = ${eName}.get(f); if (s === undefined) return INVALID;`);
            }
            lines.push(emitLine);
        } else {
            const sName = `s${i}`;
            paramNames.push(sName);
            paramValues.push(field.serialize);
            lines.push(`s = ${sName}(f, d + 1, ${kLit});`);
            lines.push('if (s === INVALID) return INVALID;');
            lines.push(`if (s !== OMIT) { ${emitLine} }`);
        }

        if (field.optional) {
            if (isStrict || field.isDefault) {
                lines.push('} else {');
                if (isStrict) lines.push(`if (hasOwn(v, ${kLit})) pd += 1;`);
                if (field.isDefault) {
                    const sName = `sd${i}`;
                    paramNames.push(sName);
                    paramValues.push(field.serialize);
                    lines.push(`s = ${sName}(undefined, d + 1, ${kLit});`);
                    lines.push('if (s === INVALID) return INVALID;');
                    lines.push(`if (s !== OMIT) { ${emitLine} }`);
                }
                lines.push('}');
            } else {
                lines.push('}');
            }
        } else if (k !== 0 && k !== 4) {
            guaranteedEmitted = true;
        }
    }

    if (isStrict) {
        lines.push('let own = 0; for (const _k in v) own += 1; if (own !== pd) return INVALID;');
    }
    lines.push('return out + "}";');

    try {
        const factory = new Function(
            ...paramNames,
            `return function serializeDirectObject(v, d) {\n${lines.join("\n")}\n};`,
        );
        return factory(...paramValues) as FastResponseSerializer;
    } catch {
        return null;
    }
}

function tryCompileFastResponseSerializer(schema: object, depth = 0): FastResponseSerializer | null {
    if (depth > 16) return null;
    const def = readDefinition(schema);
    if (!def) return null;
    const type = def.type;
    const hasChecks = Array.isArray(def.checks) && def.checks.length > 0;

    if (type === 'string') {
        const bounds = extractSimpleLengthBounds(def);
        if (bounds !== null) {
            const { min, max } = bounds;
            if (min === 0 && max === Infinity) {
                return (v) => (typeof v === 'string' ? stringifyJsonString(v) : FAST_RESPONSE_INVALID);
            }
            return (v) => (typeof v === 'string' && v.length >= min && v.length <= max
                ? stringifyJsonString(v) : FAST_RESPONSE_INVALID);
        }
        const checkRunner = compileGenericChecks(def.checks);
        if (checkRunner === null) return null;
        return (v) => {
            if (typeof v !== 'string') return FAST_RESPONSE_INVALID;
            const checked = checkRunner(v);
            return typeof checked === 'string' ? stringifyJsonString(checked) : FAST_RESPONSE_INVALID;
        };
    }

    if (type === 'number') {
        const bounds = extractSimpleNumberBounds(def);
        if (bounds === null) return null;
        const { safeInt, min, minInclusive, max, maxInclusive } = bounds;
        if (!safeInt && min === -Infinity && max === Infinity) {
            return (v) => (typeof v === 'number' && Number.isFinite(v) ? '' + v : FAST_RESPONSE_INVALID);
        }
        return (v) => {
            if (typeof v !== 'number') return FAST_RESPONSE_INVALID;
            if (safeInt ? !Number.isSafeInteger(v) : !Number.isFinite(v)) return FAST_RESPONSE_INVALID;
            if (min !== -Infinity && (minInclusive ? v < min : v <= min)) return FAST_RESPONSE_INVALID;
            if (max !== Infinity && (maxInclusive ? v > max : v >= max)) return FAST_RESPONSE_INVALID;
            return '' + v;
        };
    }

    if (type === 'boolean') {
        if (hasChecks) return null;
        return (v) => (typeof v === 'boolean' ? (v ? 'true' : 'false') : FAST_RESPONSE_INVALID);
    }

    if (type === 'null') {
        if (hasChecks) return null;
        return (v) => (v === null ? 'null' : FAST_RESPONSE_INVALID);
    }

    if (type === 'undefined') {
        if (hasChecks) return null;
        return (v) => (v === undefined ? FAST_RESPONSE_OMIT : FAST_RESPONSE_INVALID);
    }

    if (type === 'unknown' || type === 'any') {
        if (hasChecks) return null;
        return (v, d, k) => {
            const s = stringifyJsonValue(v, d, k);
            return s === undefined ? FAST_RESPONSE_OMIT : s;
        };
    }

    if (type === 'never') {
        if (hasChecks) return null;
        return () => FAST_RESPONSE_INVALID;
    }

    if (type === 'lazy') {
        if (hasChecks || typeof def.getter !== 'function') return null;
        const target = (def.getter as () => unknown)();
        if (target === null || typeof target !== 'object') return null;
        return tryCompileFastResponseSerializer(target, depth + 1);
    }

    if (type === 'pipe') {
        if (hasChecks || def.in === null || typeof def.in !== 'object' || def.out === null || typeof def.out !== 'object') {
            return null;
        }
        const inValidator = tryCompileFastResponseValidator(def.in, depth + 1);
        if (inValidator === null) return null;
        const outDef = readDefinition(def.out);
        if (!outDef) return null;
        const outHasChecks = Array.isArray(outDef.checks) && outDef.checks.length > 0;
        if (
            outDef.type === 'transform'
            && !outHasChecks
            && typeof outDef.transform === 'function'
            && (outDef.transform as (...args: unknown[]) => unknown).length <= 1
        ) {
            const transform = outDef.transform as (val: unknown) => unknown;
            return (v, d, k) => {
                const parsedIn = inValidator(v);
                if (parsedIn === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                const transformed = transform(parsedIn);
                if (transformed instanceof Promise) return FAST_RESPONSE_INVALID;
                const s = stringifyJsonValue(transformed, d, k);
                return s === undefined ? FAST_RESPONSE_OMIT : s;
            };
        }
        const outSerializer = tryCompileFastResponseSerializer(def.out, depth + 1)
            ?? createLeafZodFallbackSerializer(def.out);
        if (outSerializer === null) return null;
        return (v, d, k) => {
            const parsedIn = inValidator(v);
            if (parsedIn === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
            return outSerializer(parsedIn, d, k);
        };
    }

        if (type === 'literal') {
        if (hasChecks || !Array.isArray(def.values) || def.values.length === 0) return null;
        const literals = def.values as unknown[];
        for (let i = 0; i < literals.length; i += 1) {
            const lit = literals[i];
            if (lit !== null && typeof lit !== 'string' && typeof lit !== 'number' && typeof lit !== 'boolean') {
                return null;
            }
            if (typeof lit === 'number' && Number.isNaN(lit)) return null;
        }
        if (literals.length === 1) {
            const expected = literals[0];
            const encoded = JSON.stringify(expected);
            return (v) => (v === expected ? encoded : FAST_RESPONSE_INVALID);
        }
        const encodedByLit = new Map<unknown, string>();
        for (let i = 0; i < literals.length; i += 1) {
            encodedByLit.set(literals[i], JSON.stringify(literals[i]));
        }
        return (v) => encodedByLit.get(v) ?? FAST_RESPONSE_INVALID;
    }

    if (type === 'enum') {
        if (hasChecks || def.entries === null || typeof def.entries !== 'object') return null;
        const values = Object.values(def.entries as Record<string, unknown>);
        if (values.length === 0) return null;
        const encodedByVal = new Map<unknown, string>();
        for (let i = 0; i < values.length; i += 1) {
            const entry = values[i];
            if (typeof entry !== 'string' && typeof entry !== 'number') return null;
            encodedByVal.set(entry, JSON.stringify(entry));
        }
        return (v) => encodedByVal.get(v) ?? FAST_RESPONSE_INVALID;
    }

    if (type === 'optional') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        const inner = tryCompileFastResponseSerializer(def.innerType, depth + 1)
            ?? createLeafZodFallbackSerializer(def.innerType);
        if (inner === null) return null;
        return (v, d, k) => (v === undefined ? FAST_RESPONSE_OMIT : inner(v, d, k));
    }

    if (type === 'nullable') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        const inner = tryCompileFastResponseSerializer(def.innerType, depth + 1)
            ?? createLeafZodFallbackSerializer(def.innerType);
        if (inner === null) return null;
        return (v, d, k) => (v === null ? 'null' : inner(v, d, k));
    }

    if (type === 'readonly') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        return tryCompileFastResponseSerializer(def.innerType, depth + 1);
    }

    if (type === 'default') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        const inner = tryCompileFastResponseSerializer(def.innerType, depth + 1)
            ?? createLeafZodFallbackSerializer(def.innerType);
        const fallback = createLeafZodFallbackValidator(schema);
        if (inner === null || fallback === null) return null;
        return (v, d, k) => {
            if (v !== undefined) return inner(v, d, k);
            const mat = fallback(undefined);
            if (mat === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
            const s = stringifyJsonValue(mat, d, k);
            return s === undefined ? FAST_RESPONSE_OMIT : s;
        };
    }

    if (type === 'record') {
        if (hasChecks || def.keyType === null || typeof def.keyType !== 'object' || def.valueType === null || typeof def.valueType !== 'object') {
            return null;
        }
        const keyValidator = tryCompileFastResponseValidator(def.keyType, depth + 1);
        const valueSerializer = tryCompileFastResponseSerializer(def.valueType, depth + 1);
        if (keyValidator === null || valueSerializer === null) return null;
        return (v, d) => {
            if (d > MAX_DIRECT_JSON_DEPTH || v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
            if (!isSafeFlatObjectPrototype(Object.getPrototypeOf(v))) return FAST_RESPONSE_INVALID;
            const record = v as Record<string, unknown>;
            if (typeof record.toJSON === 'function') return FAST_RESPONSE_INVALID;
            let out = '{';
            let first = true;
            for (const key in record) {
                if (keyValidator(key) === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                const s = valueSerializer(record[key], d + 1, key);
                if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                if (s === FAST_RESPONSE_OMIT) continue;
                const prefix = stringifyJsonString(key) + ':';
                if (first) {
                    out += prefix + s;
                    first = false;
                } else {
                    out += ',' + prefix + s;
                }
            }
            return out + '}';
        };
    }

    if (type === 'union') {
        const unionChecks = hasChecks ? compileGenericChecks(def.checks) : null;
        if ((hasChecks && unionChecks === null) || !Array.isArray(def.options) || def.options.length === 0 || def.options.length > 32) {
            return null;
        }
        const options = def.options as unknown[];
        const armSerializers: FastResponseSerializer[] = new Array(options.length);
        const armValidators: FastResponseValidator[] | null = unionChecks !== null ? new Array(options.length) : null;
        for (let i = 0; i < options.length; i += 1) {
            const opt = options[i];
            if (opt === null || typeof opt !== 'object') return null;
            const compiled = tryCompileFastResponseSerializer(opt, depth + 1)
                ?? createLeafZodFallbackSerializer(opt);
            if (compiled === null) return null;
            armSerializers[i] = compiled;
            if (armValidators !== null) {
                const valCompiled = tryCompileFastResponseValidator(opt, depth + 1)
                    ?? createLeafZodFallbackValidator(opt);
                if (valCompiled === null) return null;
                armValidators[i] = valCompiled;
            }
        }
        const disc = tryExtractObjectDiscriminator(options);
        if (disc !== null) {
            const discKey = disc.key;
            if (unionChecks === null) {
                const byTag = new Map<unknown, FastResponseSerializer>();
                for (let i = 0; i < armSerializers.length; i += 1) {
                    byTag.set(disc.armValues[i]!, armSerializers[i]!);
                }
                return (v, d, k) => {
                    if (v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
                    const arm = byTag.get((v as Record<string, unknown>)[discKey]);
                    return arm !== undefined ? arm(v, d, k) : FAST_RESPONSE_INVALID;
                };
            }
            const byTag = new Map<unknown, Readonly<{ serialize: FastResponseSerializer; validate: FastResponseValidator }>>();
            for (let i = 0; i < armSerializers.length; i += 1) {
                byTag.set(disc.armValues[i]!, { serialize: armSerializers[i]!, validate: armValidators![i]! });
            }
            return (v, d, k) => {
                if (v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
                const arm = byTag.get((v as Record<string, unknown>)[discKey]);
                if (arm === undefined) return FAST_RESPONSE_INVALID;
                const validated = arm.validate(v);
                if (validated === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                const checked = unionChecks(validated);
                if (checked === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                return arm.serialize(checked, d, k);
            };
        }
        const armCount = armSerializers.length;
        if (unionChecks === null) {
            return (v, d, k) => {
                for (let i = 0; i < armCount; i += 1) {
                    const res = armSerializers[i]!(v, d, k);
                    if (res !== FAST_RESPONSE_INVALID) return res;
                }
                return FAST_RESPONSE_INVALID;
            };
        }
        return (v, d, k) => {
            for (let i = 0; i < armCount; i += 1) {
                const validated = armValidators![i]!(v);
                if (validated !== FAST_RESPONSE_INVALID) {
                    const checked = unionChecks(validated);
                    if (checked === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    return armSerializers[i]!(checked, d, k);
                }
            }
            return FAST_RESPONSE_INVALID;
        };
    }

    if (type === 'array') {
        const bounds = extractSimpleLengthBounds(def);
        const arrayChecks = bounds === null ? compileGenericChecks(def.checks) : null;
        if ((bounds === null && arrayChecks === null) || def.element === null || typeof def.element !== 'object') return null;
        const elementSerializer = tryCompileFastResponseSerializer(def.element, depth + 1)
            ?? createLeafZodFallbackSerializer(def.element);
        if (elementSerializer === null) return null;
        const elementValidator = arrayChecks !== null
            ? (tryCompileFastResponseValidator(def.element, depth + 1) ?? createLeafZodFallbackValidator(def.element))
            : null;
        if (arrayChecks !== null && elementValidator === null) return null;
        const min = bounds?.min ?? 0;
        const max = bounds?.max ?? Infinity;
        if (arrayChecks === null) {
            return (v, d) => {
                if (d > MAX_DIRECT_JSON_DEPTH || !Array.isArray(v)) return FAST_RESPONSE_INVALID;
                const len = v.length;
                if (len < min || len > max) return FAST_RESPONSE_INVALID;
                if (len === 0) return '[]';
                let out = '[';
                for (let i = 0; i < len; i += 1) {
                    const res = elementSerializer(v[i], d + 1, i < 256 ? SMALL_ARRAY_INDEX_STRINGS[i]! : String(i));
                    if (res === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    const elem = res === FAST_RESPONSE_OMIT ? 'null' : res;
                    out += i === 0 ? elem : ',' + elem;
                }
                return out + ']';
            };
        }
        return (v, d) => {
            if (d > MAX_DIRECT_JSON_DEPTH || !Array.isArray(v)) return FAST_RESPONSE_INVALID;
            const len = v.length;
            if (len < min || len > max) return FAST_RESPONSE_INVALID;
            let copy: unknown[] | undefined;
            for (let i = 0; i < len; i += 1) {
                const item = v[i];
                const validated = elementValidator!(item);
                if (validated === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                if (validated !== item) {
                    if (copy === undefined) copy = v.slice();
                    copy[i] = validated;
                }
            }
            const checked = arrayChecks(copy ?? v);
            if (checked === FAST_RESPONSE_INVALID || !Array.isArray(checked)) return FAST_RESPONSE_INVALID;
            const outLen = checked.length;
            if (outLen === 0) return '[]';
            let out = '[';
            for (let i = 0; i < outLen; i += 1) {
                const res = elementSerializer(checked[i], d + 1, i < 256 ? SMALL_ARRAY_INDEX_STRINGS[i]! : String(i));
                if (res === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                const elem = res === FAST_RESPONSE_OMIT ? 'null' : res;
                out += i === 0 ? elem : ',' + elem;
            }
            return out + ']';
        };
    }

    if (type === 'object') {
        const objectChecks = hasChecks ? compileGenericChecks(def.checks) : null;
        if (hasChecks && objectChecks === null) return null;
        let mode: 'strip' | 'strict' | 'loose';
        if (def.catchall === undefined) {
            mode = 'strip';
        } else if (typeof def.catchall === 'object' && def.catchall !== null) {
            const catchallType = readDefinition(def.catchall)?.type;
            if (catchallType === 'never') mode = 'strict';
            else if (catchallType === 'unknown') mode = 'loose';
            else return null;
        } else {
            return null;
        }
        const shape = def.shape;
        if (shape === null || typeof shape !== 'object') return null;
        const shapeRecord = shape as Record<string, unknown>;
        const keys = Object.keys(shapeRecord);
        const keyCount = keys.length;
        const keyIndices = Object.create(null) as Record<string, number>;
        const fields: CompiledSerializerField[] = new Array(keyCount);
        let defaultFieldIndices: number[] | null = null;
        let requiredCount = 0;
        let hasArrayIndexKey = false;
        let hasObjectProtoKey = false;
        for (let i = 0; i < keyCount; i += 1) {
            const key = keys[i]!;
            if (!hasArrayIndexKey && isCanonicalArrayIndex(key)) hasArrayIndexKey = true;
            if (!hasObjectProtoKey && key in Object.prototype) hasObjectProtoKey = true;
            const fieldSchema = shapeRecord[key];
            if (fieldSchema === null || typeof fieldSchema !== 'object') return null;
            const fieldDef = readDefinition(fieldSchema);
            if (!fieldDef) return null;
            const fieldType = fieldDef.type;
            if (fieldType === 'prefault' || fieldType === 'catch') {
                return null;
            }
            const isDefault = fieldType === 'default';
            const optional = fieldType === 'optional' || isDefault;
            if (isDefault) {
                (defaultFieldIndices ??= []).push(i);
            } else if (!optional) {
                requiredCount += 1;
            }
            const serialize = tryCompileFastResponseSerializer(fieldSchema, depth + 1)
                ?? createLeafZodFallbackSerializer(fieldSchema);
            if (serialize === null) return null;
            const spec = isDefault
                ? { kind: 0 as SerializerFieldKind, literalValue: undefined, literalJson: '', enumMap: null }
                : classifySerializerFieldSpec(fieldSchema);
            keyIndices[key] = i;
            const qp = JSON.stringify(key) + ':';
            fields[i] = {
                key,
                quotedPrefix: qp,
                commaQuotedPrefix: ',' + qp,
                optional,
                isDefault,
                kind: spec.kind,
                literalValue: spec.literalValue,
                literalJson: spec.literalJson,
                enumMap: spec.enumMap,
                serialize,
            };
        }
        if (hasArrayIndexKey || hasObjectProtoKey) return null;
        const hasDefaults = defaultFieldIndices !== null;
        const serializeFieldInline = (field: CompiledSerializerField, raw: unknown, d: number): FastResponseSerializerResult => {
            switch (field.kind) {
                case 1: return typeof raw === 'string' ? stringifyJsonString(raw) : FAST_RESPONSE_INVALID;
                case 2: return typeof raw === 'number' && Number.isFinite(raw) ? '' + raw : FAST_RESPONSE_INVALID;
                case 3: return typeof raw === 'boolean' ? (raw ? 'true' : 'false') : FAST_RESPONSE_INVALID;
                case 4: { const s = stringifyJsonValue(raw, d, field.key); return s === undefined ? FAST_RESPONSE_OMIT : s; }
                case 5: return raw === null ? 'null' : (typeof raw === 'string' ? stringifyJsonString(raw) : FAST_RESPONSE_INVALID);
                case 6: return typeof raw === 'number' && raw >= 0 && Number.isSafeInteger(raw) ? '' + raw : FAST_RESPONSE_INVALID;
                case 7: return typeof raw === 'string' && raw.length > 0 ? stringifyJsonString(raw) : FAST_RESPONSE_INVALID;
                case 8: return raw === field.literalValue ? field.literalJson : FAST_RESPONSE_INVALID;
                case 9: return field.enumMap!.get(raw) ?? FAST_RESPONSE_INVALID;
                default: return field.serialize(raw, d, field.key);
            }
        };

        // Compiled monomorphic direct-property serializer for strip/strict objects (zero field loop,
        // zero megamorphic record[field.key] loads, zero switch dispatch, static leading-comma elimination).
        // Uses ONLY static schema metadata (JSON-escaped keys & field kinds), never runtime data, and
        // fails closed to the loop serializer below if dynamic function compilation is disallowed.
        if ((mode === 'strip' || mode === 'strict') && objectChecks === null && keyCount <= 128) {
            const compiledDirect = tryCompileDirectObjectSerializer(mode, fields);
            if (compiledDirect !== null) return compiledDirect;
        }

        // Fast single-loop serializer for strip/strict schemas (zero hash lookups, zero for..in on strip, zero cloning!)
        if (mode === 'strip' && objectChecks === null) {
            return (v, d) => {
                if (d > MAX_DIRECT_JSON_DEPTH || v === null || typeof v !== 'object' || Array.isArray(v)) {
                    return FAST_RESPONSE_INVALID;
                }
                const proto = Object.getPrototypeOf(v);
                if (proto !== Object.prototype && proto !== null && !isSafeFlatObjectPrototype(proto)) return FAST_RESPONSE_INVALID;
                const record = v as Record<string, unknown>;
                if (typeof record.toJSON === 'function') return FAST_RESPONSE_INVALID;
                let out = '{';
                let first = true;
                for (let i = 0; i < keyCount; i += 1) {
                    const field = fields[i]!;
                    const raw = record[field.key];
                    if (raw === undefined) {
                        if (!field.optional) return FAST_RESPONSE_INVALID;
                        if (field.isDefault) {
                            const s = field.serialize(undefined, d + 1, field.key);
                            if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                            if (s !== FAST_RESPONSE_OMIT) {
                                out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                                first = false;
                            }
                        }
                        continue;
                    }
                    const s = serializeFieldInline(field, raw, d + 1);
                    if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    if (s === FAST_RESPONSE_OMIT) continue;
                    out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                    first = false;
                }
                return out + '}';
            };
        }

        if (mode === 'strict' && objectChecks === null) {
            return (v, d) => {
                if (d > MAX_DIRECT_JSON_DEPTH || v === null || typeof v !== 'object' || Array.isArray(v)) {
                    return FAST_RESPONSE_INVALID;
                }
                const proto = Object.getPrototypeOf(v);
                if (proto !== Object.prototype && proto !== null && !isSafeFlatObjectPrototype(proto)) return FAST_RESPONSE_INVALID;
                const record = v as Record<string, unknown>;
                if (typeof record.toJSON === 'function') return FAST_RESPONSE_INVALID;
                let out = '{';
                let first = true;
                let presentDeclared = 0;
                for (let i = 0; i < keyCount; i += 1) {
                    const field = fields[i]!;
                    const raw = record[field.key];
                    if (raw === undefined) {
                        if (field.key in record) presentDeclared += 1;
                        if (!field.optional) return FAST_RESPONSE_INVALID;
                        if (field.isDefault) {
                            const s = field.serialize(undefined, d + 1, field.key);
                            if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                            if (s !== FAST_RESPONSE_OMIT) {
                                out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                                first = false;
                            }
                        }
                        continue;
                    }
                    presentDeclared += 1;
                    const s = serializeFieldInline(field, raw, d + 1);
                    if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    if (s === FAST_RESPONSE_OMIT) continue;
                    out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                    first = false;
                }
                let ownKeyCount = 0;
                for (const _k in record) ownKeyCount += 1;
                if (ownKeyCount !== presentDeclared) return FAST_RESPONSE_INVALID;
                return out + '}';
            };
        }

        // General path (loose mode or objectChecks): check unknown keys via for..in, emit in declared order with zero cloning.
        // For schemas <= 96 keys with no defaults (e.g., ChangesResponseSchema, V2SessionRecordSchema),
        // track a 96-bit present-key mask in Pass 1 so Pass 2 skips all absent optional fields.
        const useGeneralBitmask = !hasDefaults && keyCount > 12 && keyCount <= 96;
        return (v, d) => {
            if (d > MAX_DIRECT_JSON_DEPTH || v === null || typeof v !== 'object' || Array.isArray(v)) {
                return FAST_RESPONSE_INVALID;
            }
            const proto = Object.getPrototypeOf(v);
            if (proto !== Object.prototype && proto !== null && !isSafeFlatObjectPrototype(proto)) return FAST_RESPONSE_INVALID;
            const record = v as Record<string, unknown>;
            if (typeof record.toJSON === 'function') return FAST_RESPONSE_INVALID;
            if (objectChecks !== null && hasDefaults) return FAST_RESPONSE_INVALID;
            let passthroughKeys: string[] | undefined;
            let seenUnknown = false;
            let m0 = 0;
            let m1 = 0;
            let m2 = 0;
            let seenRequired = 0;
            for (const key in record) {
                const c0 = key.charCodeAt(0);
                if (c0 >= 0x30 && c0 <= 0x39 && isCanonicalArrayIndex(key)) {
                    return FAST_RESPONSE_INVALID;
                }
                const idx = keyIndices[key];
                if (idx === undefined) {
                    if (mode === 'strict') return FAST_RESPONSE_INVALID;
                    seenUnknown = true;
                    if (mode === 'loose') {
                        if (passthroughKeys === undefined) passthroughKeys = [key];
                        else passthroughKeys.push(key);
                    }
                } else if (useGeneralBitmask) {
                    if (idx < 32) m0 |= 1 << idx;
                    else if (idx < 64) m1 |= 1 << (idx - 32);
                    else m2 |= 1 << (idx - 64);
                    if (!fields[idx]!.optional) seenRequired += 1;
                }
            }
            if (objectChecks !== null && seenUnknown && mode === 'strip') {
                return FAST_RESPONSE_INVALID;
            }
            if (useGeneralBitmask && seenRequired !== requiredCount) {
                return FAST_RESPONSE_INVALID;
            }
            let out = '{';
            let first = true;
            if (useGeneralBitmask) {
                while (m0 !== 0) {
                    const low = m0 & -m0;
                    const field = fields[31 - Math.clz32(low)]!;
                    m0 ^= low;
                    const raw = record[field.key];
                    if (raw === undefined) {
                        if (!field.optional) return FAST_RESPONSE_INVALID;
                        continue;
                    }
                    const s = serializeFieldInline(field, raw, d + 1);
                    if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    if (s === FAST_RESPONSE_OMIT) continue;
                    out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                    first = false;
                }
                while (m1 !== 0) {
                    const low = m1 & -m1;
                    const field = fields[63 - Math.clz32(low)]!;
                    m1 ^= low;
                    const raw = record[field.key];
                    if (raw === undefined) {
                        if (!field.optional) return FAST_RESPONSE_INVALID;
                        continue;
                    }
                    const s = serializeFieldInline(field, raw, d + 1);
                    if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    if (s === FAST_RESPONSE_OMIT) continue;
                    out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                    first = false;
                }
                while (m2 !== 0) {
                    const low = m2 & -m2;
                    const field = fields[95 - Math.clz32(low)]!;
                    m2 ^= low;
                    const raw = record[field.key];
                    if (raw === undefined) {
                        if (!field.optional) return FAST_RESPONSE_INVALID;
                        continue;
                    }
                    const s = serializeFieldInline(field, raw, d + 1);
                    if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    if (s === FAST_RESPONSE_OMIT) continue;
                    out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                    first = false;
                }
            } else {
                for (let i = 0; i < keyCount; i += 1) {
                    const field = fields[i]!;
                    const raw = record[field.key];
                    if (raw === undefined) {
                        if (!field.optional) return FAST_RESPONSE_INVALID;
                        if (field.isDefault) {
                            const s = field.serialize(undefined, d + 1, field.key);
                            if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                            if (s !== FAST_RESPONSE_OMIT) {
                                out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                                first = false;
                            }
                        }
                        continue;
                    }
                    const s = serializeFieldInline(field, raw, d + 1);
                    if (s === FAST_RESPONSE_INVALID) return FAST_RESPONSE_INVALID;
                    if (s === FAST_RESPONSE_OMIT) continue;
                    out += first ? field.quotedPrefix + s : field.commaQuotedPrefix + s;
                    first = false;
                }
            }
            if (objectChecks !== null) {
                const checked = objectChecks(record);
                if (checked === FAST_RESPONSE_INVALID || checked !== record) return FAST_RESPONSE_INVALID;
            }
            if (passthroughKeys !== undefined) {
                for (let i = 0; i < passthroughKeys.length; i += 1) {
                    const key = passthroughKeys[i]!;
                    const raw = record[key];
                    if (raw === undefined) continue;
                    const s = stringifyJsonValue(raw, d + 1, key);
                    if (s === undefined) continue;
                    const prefix = stringifyJsonString(key) + ':';
                    out += first ? prefix + s : ',' + prefix + s;
                    first = false;
                }
            }
            return out + '}';
        };
    }

    return null;
}

const fastResponseSerializers = new WeakMap<core.$ZodType, FastResponseSerializer | null>();

function getFastResponseSerializer(schema: core.$ZodType): FastResponseSerializer | null {
    let serializer = fastResponseSerializers.get(schema);
    if (serializer === undefined) {
        serializer = tryCompileFastResponseSerializer(schema);
        fastResponseSerializers.set(schema, serializer);
    }
    return serializer;
}

const fastResponseValidators = new WeakMap<core.$ZodType, FastResponseValidator | null>();

function getFastResponseValidator(schema: core.$ZodType): FastResponseValidator | null {
    let validator = fastResponseValidators.get(schema);
    if (validator === undefined) {
        validator = tryCompileFastResponseValidator(schema);
        fastResponseValidators.set(schema, validator);
    }
    return validator;
}

const responseSchemas = new WeakMap<object, core.$ZodType | null>();

function resolveResponseZodSchema(schema: unknown, declared?: unknown): core.$ZodType | null {
    if (schema === null || typeof schema !== 'object') return null;
    const existing = responseSchemas.get(schema);
    if (existing !== undefined) return existing;
    let candidate: unknown;
    if (declared !== undefined && declared !== schema && declared !== null && typeof declared === 'object') {
        candidate = resolveConcreteZodSchema(declared);
    } else {
        candidate = schema instanceof core.$ZodType ? schema : Reflect.get(schema, 'properties');
    }
    const resolved: core.$ZodType | null = candidate instanceof core.$ZodType ? candidate : null;
    responseSchemas.set(schema, resolved);
    return resolved;
}

const admittedResponseSerializerCompiler: typeof serializerCompiler = route => {
    const declared = route.schema !== null && typeof route.schema === 'object'
        ? declaredSchemas.get(route.schema) ?? route.schema : route.schema;
    let compiledSchema: core.$ZodType | null | undefined;
    let fastCompiled = false;
    let fastSerialize: FastResponseSerializer | null = null;
    let fastValidate: FastResponseValidator | null | undefined;
    let orderedRootResolved = false;
    let orderedRootOrder: DeclaredOrder | null = null;
    let orderedRootInner: InnerSchema = null;
    let fallbackSerializer: ReturnType<typeof serializerCompiler> | undefined;
    return function serializeAdmittedResponse(data: unknown) {
        if (data !== null && typeof data === 'object') {
            const admitted = admittedResponses.get(data);
            if (admitted !== undefined) {
                if (admitted === declared) {
                    return JSON.stringify(data);
                }
                if (typeof admitted === 'object' && admitted !== null) {
                    if (
                        preSerializedResponseSymbol in admitted
                        && (admitted as PreSerializedResponse).schema === declared
                    ) {
                        return (admitted as PreSerializedResponse).json;
                    }
                    if (
                        orderedAssembledResponseSymbol in admitted
                        && (admitted as OrderedAssembledResponse).schema === declared
                    ) {
                        if (!orderedRootResolved) {
                            if (compiledSchema === undefined) {
                                compiledSchema = resolveResponseZodSchema(route.schema, declared);
                            }
                            const targetSchema = compiledSchema ?? (declared as object);
                            orderedRootInner = innerObjectOrArraySchema(targetSchema);
                            orderedRootOrder = orderedRootInner !== null && orderedRootInner.kind === 'object'
                                ? declaredOrder(orderedRootInner.schema)
                                : null;
                            orderedRootResolved = true;
                        }
                        if (orderedRootOrder !== null && !Array.isArray(data)) {
                            return stringifyObjectWithOrder(orderedRootOrder, data as Record<string, unknown>, 0);
                        }
                        return stringifyAsDeclared(compiledSchema ?? (declared as object), data);
                    }
                }
            }
        }
        if (compiledSchema === undefined) {
            compiledSchema = resolveResponseZodSchema(route.schema, declared);
        }
        if (compiledSchema === null) {
            return (fallbackSerializer ??= serializerCompiler(route))(data);
        }
        if (!fastCompiled) {
            fastSerialize = getFastResponseSerializer(compiledSchema);
            fastCompiled = true;
        }
        if (fastSerialize !== null) {
            const fastJson = fastSerialize(data, 0, '');
            if (typeof fastJson === 'string') {
                return fastJson;
            }
        }
        if (fastValidate === undefined) {
            fastValidate = getFastResponseValidator(compiledSchema);
        }
        if (fastValidate !== null) {
            const fast = fastValidate(data);
            if (fast !== FAST_RESPONSE_INVALID) {
                return JSON.stringify(fast);
            }
        }
        const result = core.safeParse(compiledSchema, data);
        if (result.error) {
            throw new ResponseSerializationError(route.method, route.url, { cause: result.error });
        }
        return JSON.stringify(result.data);
    };
};
