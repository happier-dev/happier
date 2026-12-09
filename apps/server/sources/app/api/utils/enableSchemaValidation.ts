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

const lazyUnwrappingValidatorCompiler: typeof validatorCompiler = route => {
    const declared = route.schema !== null && typeof route.schema === 'object'
        ? declaredSchemas.get(route.schema) : undefined;
    if (!declared || typeof declared !== 'object') {
        if (route.schema instanceof core.$ZodType) {
            const concrete = route.schema;
            let errorFallback: ReturnType<typeof validatorCompiler> | undefined;
            return function validateConcreteZodSchema(data: unknown) {
                const result = core.safeParse(concrete, data);
                if (!result.error) return { value: result.data };
                return (errorFallback ??= validatorCompiler(route))(data);
            };
        }
        return validatorCompiler(route);
    }
    let concreteSchema: core.$ZodType | null | undefined;
    let fallbackValidate: ReturnType<typeof validatorCompiler> | undefined;
    return function validateLazyZodSchema(data: unknown) {
        if (concreteSchema === undefined) {
            const concrete = resolveConcreteZodSchema(declared);
            if (concrete instanceof core.$ZodType) {
                concreteSchema = concrete;
            } else {
                concreteSchema = null;
                fallbackValidate = validatorCompiler(route);
            }
        }
        if (concreteSchema === null) {
            return fallbackValidate!(data);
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

function declaredOrder(schema: object): DeclaredOrder | null {
    let order = declaredOrders.get(schema);
    if (order === undefined) {
        const shape = readDefinition(schema)?.shape;
        if (shape !== null && typeof shape === 'object') {
            const shapeRecord = shape as Record<string, unknown>;
            const keys = Object.keys(shapeRecord);
            const keyIndices = Object.create(null) as Record<string, number>;
            const nested: NestedMemberOrder[] = [];
            for (let i = 0; i < keys.length; i += 1) {
                const key = keys[i]!;
                keyIndices[key] = i;
                const member = shapeRecord[key];
                if (member !== null && typeof member === 'object') {
                    const inner = innerObjectOrArraySchema(member);
                    if (inner !== null) nested.push({ key, kind: inner.kind, schema: inner.schema });
                }
            }
            order = { keys, keyIndices, nested };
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

function orderObjectWithOrder(order: DeclaredOrder, source: Record<string, unknown>): Record<string, unknown> {
    // Members already in declared order (and unchanged below) keep the producer's object.
    let changed = false;
    let singleChangedKey: string | undefined;
    let singleChangedValue: unknown;
    let values: Map<string, unknown> | undefined;
    const proto = Object.getPrototypeOf(source);
    const isPlain = proto === Object.prototype || proto === null;
    const nested = order.nested;
    const nestedLength = nested.length;
    if (nestedLength > 0) {
        for (let index = 0; index < nestedLength; index++) {
            const entry = nested[index]!;
            const key = entry.key;
            const current = source[key];
            if (current === null || typeof current !== 'object') continue;
            if (!isPlain && !Object.hasOwn(source, key)) continue;
            let value: unknown;
            if (entry.kind === 'array') {
                if (Array.isArray(current)) {
                    let elementInner = entry.cachedArrayInner;
                    if (elementInner === undefined) {
                        elementInner = innerObjectOrArraySchema(entry.schema);
                        entry.cachedArrayInner = elementInner;
                    }
                    if (elementInner === null) {
                        value = current;
                    } else if (elementInner.kind === 'object') {
                        let elementOrder = entry.cachedArrayElementOrder;
                        if (elementOrder === undefined) {
                            elementOrder = declaredOrder(elementInner.schema);
                            entry.cachedArrayElementOrder = elementOrder;
                        }
                        value = elementOrder === null ? current : orderObjectArrayWithOrder(elementOrder, current);
                    } else {
                        value = orderArrayWithInner(elementInner, current);
                    }
                } else {
                    value = current;
                }
            } else if (Array.isArray(current)) {
                value = current;
            } else {
                let childOrder = entry.cachedObjectOrder;
                if (childOrder === undefined) {
                    childOrder = declaredOrder(entry.schema);
                    entry.cachedObjectOrder = childOrder;
                }
                value = childOrder === null ? current : orderObjectWithOrder(childOrder, current as Record<string, unknown>);
            }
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
    const keys = order.keys;
    const keyCount = keys.length;
    const keyIndices = order.keyIndices;
    let sourceKeys: string[] | undefined;
    if (!changed) {
        // Declared members must lead, in declaration order; pass-through members follow.
        // Avoid allocating `Object.keys(source)` or scanning skipped optional keys with `Object.hasOwn`.
        if (isPlain) {
            let expected = 0;
            let seenPassthrough = false;
            for (const key in source) {
                if (expected < keyCount && key === keys[expected]) {
                    if (seenPassthrough) { changed = true; break; }
                    expected++;
                    continue;
                }
                const idx = keyIndices[key];
                if (idx === undefined) {
                    seenPassthrough = true;
                    continue;
                }
                if (seenPassthrough || idx < expected) { changed = true; break; }
                expected = idx + 1;
            }
        } else {
            sourceKeys = Object.keys(source);
            const sourceCount = sourceKeys.length;
            let expected = 0;
            let seenPassthrough = false;
            for (let index = 0; index < sourceCount; index++) {
                const key = sourceKeys[index]!;
                if (expected < keyCount && key === keys[expected]) {
                    if (seenPassthrough) { changed = true; break; }
                    expected++;
                    continue;
                }
                const idx = keyIndices[key];
                if (idx === undefined) {
                    seenPassthrough = true;
                    continue;
                }
                if (seenPassthrough || idx < expected) { changed = true; break; }
                expected = idx + 1;
            }
        }
        if (!changed) return source;
    }
    const ordered: Record<string, unknown> = {};
    if (isPlain) {
        for (let index = 0; index < keyCount; index++) {
            const key = keys[index]!;
            const raw = source[key];
            if (raw !== undefined || (key in source && Object.hasOwn(source, key))) {
                ordered[key] = values !== undefined
                    ? (values.has(key) ? values.get(key) : raw)
                    : (key === singleChangedKey ? singleChangedValue : raw);
            }
        }
        for (const key in source) {
            if (keyIndices[key] === undefined) ordered[key] = source[key];
        }
        return ordered;
    }
    sourceKeys ??= Object.keys(source);
    let copied = 0;
    for (let index = 0; index < keyCount; index++) {
        const key = keys[index]!;
        const raw = source[key];
        if (Object.hasOwn(source, key)) {
            ordered[key] = values !== undefined
                ? (values.has(key) ? values.get(key) : raw)
                : (key === singleChangedKey ? singleChangedValue : raw);
            copied++;
        }
    }
    if (copied < sourceKeys.length) {
        for (let index = 0; index < sourceKeys.length; index++) {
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
            }
        }
        if (compiledSchema === null) {
            return fallbackSerializer!(data);
        }
        const result = core.safeParse(compiledSchema, data);
        if (result.error) {
            throw new ResponseSerializationError(route.method, route.url, { cause: result.error });
        }
        return JSON.stringify(result.data);
    };
};
