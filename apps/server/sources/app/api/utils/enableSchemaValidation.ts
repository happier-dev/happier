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
export function recordAssembledResponse<T extends object>(schema: object, value: T): T {
    admittedResponses.set(value, schema);
    return value;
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
    keyIndices: Readonly<Record<string, number>>;
    nested: readonly NestedMemberOrder[];
    nestedByIndex: readonly (NestedMemberOrder | undefined)[] | null;
}>;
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
            const keyIndices = Object.create(null) as Record<string, number>;
            const nested: NestedMemberOrder[] = [];
            let nestedByIndex: (NestedMemberOrder | undefined)[] | null = null;
            for (let i = 0; i < keys.length; i += 1) {
                const key = keys[i]!;
                keyIndices[key] = i;
                const member = shapeRecord[key];
                if (member !== null && typeof member === 'object') {
                    const inner = innerObjectOrArraySchema(member);
                    if (inner !== null && hasOrderableTarget(inner)) {
                        const entry: NestedMemberOrder = { key, kind: inner.kind, schema: inner.schema };
                        nested.push(entry);
                        (nestedByIndex ??= new Array<NestedMemberOrder | undefined>(keys.length))[i] = entry;
                    }
                }
            }
            order = { keys, keyIndices, nested, nestedByIndex };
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

    if (isPlain) {
        // Single-pass scan over present keys only: avoids probing absent optional
        // nested keys, avoids Object.keys(), and indexes nested members directly by
        // dense schema index instead of a second string-key hash lookup.
        let expected = 0;
        let seenPassthrough = false;
        let outOfOrder = false;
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
                presentDeclaredCount++;
                if (idx < minDeclaredIdx) minDeclaredIdx = idx;
                if (idx > maxDeclaredIdx) maxDeclaredIdx = idx;
                if (nestedByIndex !== null) {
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
                            }
                        }
                    }
                }
            }
        }

        const hasNestedChange = singleChangedKey !== undefined;
        if (!outOfOrder && !hasNestedChange) return source;

        const ordered: Record<string, unknown> = {};
        if (!outOfOrder) {
            for (const key in source) {
                ordered[key] = values !== undefined
                    ? (values.has(key) ? values.get(key) : source[key])
                    : (key === singleChangedKey ? singleChangedValue : source[key]);
            }
            return ordered;
        }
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
        if (bounds === null) return null;
        const { min, max } = bounds;
        if (min === 0 && max === Infinity) {
            return (v) => (typeof v === 'string' ? v : FAST_RESPONSE_INVALID);
        }
        return (v) => (typeof v === 'string' && v.length >= min && v.length <= max ? v : FAST_RESPONSE_INVALID);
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
        if (hasChecks || !Array.isArray(def.options) || def.options.length === 0 || def.options.length > 16) {
            return null;
        }
        const options = def.options as unknown[];
        const armValidators: FastResponseValidator[] = new Array(options.length);
        for (let i = 0; i < options.length; i += 1) {
            const opt = options[i];
            if (opt === null || typeof opt !== 'object') return null;
            const compiled = tryCompileFastResponseValidator(opt, depth + 1);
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
            return (v) => {
                if (v === null || typeof v !== 'object' || Array.isArray(v)) return FAST_RESPONSE_INVALID;
                const arm = byTag.get((v as Record<string, unknown>)[discKey]);
                return arm !== undefined ? arm(v) : FAST_RESPONSE_INVALID;
            };
        }
        const armCount = armValidators.length;
        return (v) => {
            for (let i = 0; i < armCount; i += 1) {
                const validated = armValidators[i]!(v);
                if (validated !== FAST_RESPONSE_INVALID) return validated;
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
        const inner = tryCompileFastResponseValidator(def.innerType, depth + 1);
        if (inner === null) return null;
        return (v) => (v === undefined ? undefined : inner(v));
    }

    if (type === 'nullable') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        const inner = tryCompileFastResponseValidator(def.innerType, depth + 1);
        if (inner === null) return null;
        return (v) => (v === null ? null : inner(v));
    }

    if (type === 'readonly') {
        if (hasChecks || def.innerType === null || typeof def.innerType !== 'object') return null;
        return tryCompileFastResponseValidator(def.innerType, depth + 1);
    }

    if (type === 'array') {
        const bounds = extractSimpleLengthBounds(def);
        if (bounds === null || def.element === null || typeof def.element !== 'object') return null;
        const elementValidator = tryCompileFastResponseValidator(def.element, depth + 1);
        if (elementValidator === null) return null;
        const { min, max } = bounds;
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
            return copy ?? v;
        };
    }

    if (type === 'object') {
        if (hasChecks) return null;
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
        for (let i = 0; i < keyCount; i += 1) {
            const key = keys[i]!;
            const fieldSchema = shapeRecord[key];
            if (fieldSchema === null || typeof fieldSchema !== 'object') return null;
            const fieldDef = readDefinition(fieldSchema);
            if (!fieldDef) return null;
            const optional = fieldDef.type === 'optional';
            const validate = tryCompileFastResponseValidator(fieldSchema, depth + 1);
            if (validate === null) return null;
            const kind = classifyFastFieldKind(fieldSchema);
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
            for (const key in record) {
                if (expected < keyCount && key === keys[expected]) {
                    if (seenPassthrough) needsRebuild = true;
                    else expected++;
                } else {
                    const idx = keyIndices[key];
                    if (idx === undefined) {
                        if (mode === 'strict') return FAST_RESPONSE_INVALID;
                        seenPassthrough = true;
                        if (mode === 'strip') needsRebuild = true;
                    } else {
                        if (seenPassthrough || idx < expected) needsRebuild = true;
                        else expected = idx + 1;
                    }
                }
            }
            let out: Record<string, unknown> | undefined = needsRebuild ? {} : undefined;
            for (let i = 0; i < keyCount; i += 1) {
                const field = fields[i]!;
                const raw = record[field.key];
                if (raw === undefined) {
                    if (!field.optional) return FAST_RESPONSE_INVALID;
                    if (out !== undefined && Object.hasOwn(record, field.key)) {
                        out[field.key] = undefined;
                    }
                    continue;
                }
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
                if (validated !== raw && out === undefined) {
                    out = {};
                    for (let j = 0; j < i; j += 1) {
                        const prevKey = fields[j]!.key;
                        if (Object.hasOwn(record, prevKey)) out[prevKey] = record[prevKey];
                    }
                }
                if (out !== undefined) {
                    out[field.key] = validated;
                }
            }
            if (out === undefined) return record;
            if (mode === 'loose' && seenPassthrough) {
                for (const key in record) {
                    if (keyIndices[key] === undefined) {
                        out[key] = record[key];
                    }
                }
            }
            return out;
        };
    }

    return null;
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
    let fastValidate: FastResponseValidator | null = null;
    let fallbackSerializer: ReturnType<typeof serializerCompiler> | undefined;
    return function serializeAdmittedResponse(data: unknown) {
        if (data !== null && typeof data === 'object') {
            const admitted = admittedResponses.get(data);
            if (admitted !== undefined) {
                if (admitted === declared) {
                    return JSON.stringify(data);
                }
                if (
                    typeof admitted === 'object'
                    && admitted !== null
                    && preSerializedResponseSymbol in admitted
                    && (admitted as PreSerializedResponse).schema === declared
                ) {
                    return (admitted as PreSerializedResponse).json;
                }
            }
        }
        if (compiledSchema === undefined) {
            compiledSchema = resolveResponseZodSchema(route.schema, declared);
            if (compiledSchema === null) {
                fallbackSerializer = serializerCompiler(route);
            } else {
                fastValidate = getFastResponseValidator(compiledSchema);
            }
        }
        if (compiledSchema === null) {
            return fallbackSerializer!(data);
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
