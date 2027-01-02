import { Buffer } from 'node:buffer';
import { fromJSONSchema } from 'zod/v4';
import {
    ACCOUNT_SCOPED_BLOB_V1_MAGIC, ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES, ACCOUNT_SCOPED_KIND_BYTE,
    ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES, ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES,
} from '../../src/crypto/accountScopedCipherEnvelope.js';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES } from '../../src/crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { core } from '../../src/zodRuntimePolicy.js';

type Schema = core.$ZodType;
type Path = readonly (string | number)[];
const unavailable = Symbol('no generated example');
const primitiveExamples = [{}, [], 'fixture', '1', 'https://example.com', 1, null];

// Wire framing for shape checks. None of these synthetic inputs can authenticate or decrypt.
const taggedBinaryExamples = [
    ...Object.entries(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES).map(([tag, { bytes }]) => {
        const frame = Buffer.alloc(bytes);
        frame[0] = Number(tag);
        return frame.toString('base64');
    }),
    ...[...new Set(Object.values(ACCOUNT_SCOPED_KIND_BYTE))].map(kind => {
        const frame = Buffer.alloc(ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES
            + ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES + 2);
        frame[0] = ACCOUNT_SCOPED_BLOB_V1_MAGIC;
        frame[1] = kind;
        return frame.toString('base64');
    }),
];

const stringsByFormat: Readonly<Record<string, string>> = {
    base64: 'Zml4dHVyZQ==',
    base64url: 'Zml4dHVyZQ',
    date: '2026-01-01',
    datetime: '2026-01-01T00:00:00.000Z',
    duration: 'PT1S',
    email: 'fixture@example.com',
    ipv4: '192.0.2.1',
    ipv6: '2001:db8::1',
    time: '00:00:00',
    url: 'https://example.com',
    uuid: '14595dcd-5ff5-401a-8c76-69311d0defbf',
};

function accepts(schema: Schema, value: unknown): boolean {
    try {
        return core.safeParse(schema, value).success;
    } catch {
        // A codec or refinement can throw on a speculative example.
        return false;
    }
}

function firstValid(schema: Schema, candidates: unknown[]): unknown {
    for (const candidate of candidates) {
        if (accepts(schema, candidate)) return candidate;
    }
    return unavailable;
}

const portableShapes = new WeakMap<Schema, Schema | undefined>();

function portableShape(schema: Schema): Schema | undefined {
    if (!schema._zod.processJSONSchema) return undefined;
    if (!portableShapes.has(schema)) {
        let shape: Schema | undefined;
        try {
            shape = fromJSONSchema(core.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
        } catch {
            // The originating parser may have no representable input.
        }
        portableShapes.set(schema, shape);
    }
    return portableShapes.get(schema);
}

function regexExamples(pattern: RegExp): string[] {
    const prefix = /^\^((?:[a-z0-9_:/#.-]|\\[./])+)(?=\[|\(|\\|\.)/i.exec(pattern.source)?.[1]?.replace(/\\/g, '') ?? '';
    const suffix = /\{\d+\}\[([a-z0-9])[^\]]*\]\$/i.exec(pattern.source)?.[1] ?? '';
    const counts = [...pattern.source.matchAll(/\{(\d+)(?:,\d*)?\}/g)].map(match => Number(match[1]));
    return [...new Set([1, 2, 8, 32, 43, 64, ...counts])]
        .filter(length => length <= 8192)
        .flatMap(length => ['a', 'A', '0', '1'].map(char => prefix + char.repeat(length) + suffix));
}

function example(schema: Schema, ancestors = new Set<Schema>(), seed?: unknown): unknown {
    if (ancestors.has(schema)) return unavailable;
    ancestors.add(schema);
    try {
        return buildExample(schema, ancestors, seed);
    } finally {
        ancestors.delete(schema);
    }
}

function buildExample(schema: Schema, ancestors: Set<Schema>, seed: unknown): unknown {
    const { def } = (schema as core.$ZodTypes)._zod;
    const checks = (def.checks ?? []).map(check => (check as core.$ZodChecks)._zod.def);
    const child = (item: Schema, value?: unknown) => example(item, ancestors, value);
    switch (def.type) {
        case 'object': {
            const full: Record<string, unknown> = {};
            const required: Record<string, unknown> = {};
            for (const [key, property] of Object.entries(def.shape)) {
                const existing = seed && typeof seed === 'object' ? (seed as Record<string, unknown>)[key] : undefined;
                const value = existing !== undefined && accepts(property, existing) ? existing : child(property, existing);
                if (value !== unavailable && value !== undefined) full[key] = value;
                if (property._zod.optin !== 'optional' && key in full) required[key] = value;
            }
            const optional = Object.keys(full).filter(key => !(key in required));
            const initial = firstValid(schema, [full, required, ...optional.map(key => ({ ...required, [key]: full[key] }))]);
            if (initial !== unavailable) return initial;
            // Refinements often relate one optional/nullable section to a tagged state.
            const emptyCollections = Object.fromEntries(Object.entries(required).map(([key, value]) =>
                [key, Array.isArray(value) ? [] : value]));
            if (accepts(schema, emptyCollections)) return emptyCollections;
            for (const [key, property] of Object.entries(def.shape)) {
                const variants = new Set([null, false, ...(Array.isArray(full[key]) ? [[]] : []), ...(property._zod.values ?? [])]);
                for (const value of variants) {
                    if (value === full[key] || !accepts(property, value)) continue;
                    const candidate = firstValid(schema, [{ ...full, [key]: value }, { ...required, [key]: value }]);
                    if (candidate !== unavailable) return candidate;
                }
            }
            return unavailable;
        }
        case 'union':
            for (const option of def.options) {
                const value = child(option, seed);
                if (value !== unavailable && accepts(schema, value)) return value;
            }
            return unavailable;
        case 'array': {
            const value = child(def.element, Array.isArray(seed) ? seed[0] : undefined);
            const minimum = Math.max(1, ...checks.flatMap(check =>
                check.check === 'min_length' ? [check.minimum] : check.check === 'length_equals' ? [check.length] : []));
            const rows = Array.isArray(seed) && seed.length ? [seed] : [];
            return firstValid(schema, value === unavailable ? [...rows, []] : [...rows, Array.from({ length: Math.min(minimum, 8192) }, () => value), []]);
        }
        case 'tuple': {
            const items = def.items.map((item, index) => child(item, Array.isArray(seed) ? seed[index] : undefined));
            return items.includes(unavailable) ? unavailable : firstValid(schema, [items]);
        }
        case 'record': {
            const key = child(def.keyType);
            const value = child(def.valueType);
            return firstValid(schema, typeof key === 'string' && value !== unavailable ? [{ [key]: value }, {}] : [{}]);
        }
        case 'intersection': {
            const left = child(def.left);
            const right = child(def.right);
            const merged = left && typeof left === 'object' && right && typeof right === 'object' ? { ...left, ...right } : unavailable;
            return firstValid(schema, [merged, left, right].filter(value => value !== unavailable));
        }
        case 'lazy': return child((schema as core.$ZodLazy)._zod.innerType, seed);
        case 'pipe': {
            const projection = def.in._zod.def.type === 'custom' && def.out._zod.def.type === 'custom' ? portableShape(schema) : undefined;
            const input = child(projection ?? def.in, seed);
            if (input !== unavailable && accepts(schema, input)) return input;
            return firstValid(schema, [child(def.out), '127.0.0.1', ...primitiveExamples].filter(value => value !== unavailable));
        }
        case 'optional': case 'default': case 'prefault':
            return firstValid(schema, [child(def.innerType, seed), undefined].filter(value => value !== unavailable));
        case 'nullable': return firstValid(schema, [child(def.innerType, seed), null].filter(value => value !== unavailable));
        case 'catch': case 'nonoptional': case 'readonly': return child(def.innerType, seed);
        case 'literal': return def.values[0];
        case 'enum': return [...(schema as core.$ZodEnum)._zod.values][0];
        case 'string': {
            const formats = checks.flatMap(check => check.check === 'string_format' ? [check] : []);
            const nativeFormat = 'format' in def && typeof def.format === 'string' ? stringsByFormat[def.format] : undefined;
            const minLength = Math.max(1, ...checks.flatMap(check =>
                check.check === 'min_length' ? [check.minimum] : check.check === 'length_equals' ? [check.length] : []));
            const maxLength = Math.min(Math.max(minLength, 64), ...checks.flatMap(check =>
                check.check === 'max_length' ? [check.maximum] : check.check === 'length_equals' ? [check.length] : []));
            const length = Math.max(minLength, Math.min(7, maxLength));
            const prefixes = checks.flatMap(check => check.check === 'string_format' && 'prefix' in check
                && typeof check.prefix === 'string' ? [check.prefix + 'fixture'] : []);
            const values = [nativeFormat, ...formats.map(check => stringsByFormat[check.format]), 'fixture', 'id', 'v1', '1', 'text/plain', '2026-01-01T00:00:00Z',
                stringsByFormat.uuid, '1700000000000', 'fixture-id', 'session-1', 'account-1', 'machine-1', 'workflow-1', 'sha256:' + '0'.repeat(64),
                '0'.repeat(64), '0'.repeat(32), 'application/json', '/fixture', 'fixture.ts',
                'https://example.com', 'Zml4dHVyZQ==', 'Zml4dHVyZQ', 'com.example', 'happier.fixture',
                '1.0', '1.0.0', './index.js', 'fixture.json', '#000000',
                ...[length, Math.min(64, maxLength), minLength].flatMap(size =>
                    size > 8192 ? [] : ['a', 'A', '0', '1'].map(char => char.repeat(size))),
                ...prefixes, ...formats.flatMap(check => check.pattern ? regexExamples(check.pattern) : []), '']
                .filter(value => value !== undefined);
            const text = firstValid(schema, values);
            if (text !== unavailable) return text;
            // Binary fields can require canonical padding and an exact byte length.
            const lengths = new Set([12, 16, 24, 32, 48, 64, 80, 96,
                Math.floor(minLength * 3 / 4), Math.floor(maxLength * 3 / 4)]);
            for (const length of lengths) {
                if (length < 1 || length > 8192) continue;
                const bytes = Buffer.alloc(length);
                const binary = firstValid(schema, [bytes.toString('base64url'), bytes.toString('base64')]);
                if (binary !== unavailable) return binary;
            }
            return checks.some(check => check.check === 'custom') ? firstValid(schema, taggedBinaryExamples) : unavailable;
        }
        case 'number': {
            const min = Math.max(-Infinity, ...checks.flatMap(check =>
                check.check === 'greater_than' && typeof check.value === 'number' ? [check.value + (check.inclusive ? 0 : 1)] : []));
            const max = Math.min(Infinity, ...checks.flatMap(check =>
                check.check === 'less_than' && typeof check.value === 'number' ? [check.value - (check.inclusive ? 0 : 1)] : []));
            return firstValid(schema, [1, 0, min, max, (min + max) / 2, 1_700_000_000_000, 1_700_000_000].filter(Number.isFinite));
        }
        case 'boolean': return firstValid(schema, [true, false]);
        case 'null': return null;
        case 'undefined': case 'void': return undefined;
        case 'unknown': case 'any': return {};
        case 'custom': return firstValid(schema, [...primitiveExamples, new Uint8Array([0])]);
        default: return firstValid(schema, primitiveExamples);
    }
}

/** Expand a top-level answer union, including one hidden by normal schema composition. */
export function answerMembers(
    schema: Schema,
    isExact: (schema: Schema) => boolean,
    exact?: Schema,
): { member: Schema; exact?: Schema }[] {
    const boundary = isExact(schema) ? schema : exact;
    const { def } = (schema as core.$ZodTypes)._zod;
    switch (def.type) {
        case 'union': return def.options.flatMap(option => answerMembers(option, isExact, boundary));
        case 'lazy': return answerMembers((schema as core.$ZodLazy)._zod.innerType, isExact, boundary);
        case 'pipe':
            // A preprocessing transform has no input shape. Keep the whole pipe
            // as the reader so every generated input still passes its transform.
            return def.in._zod.def.type === 'transform'
                ? [{ member: schema, exact: boundary }]
                : answerMembers(def.in, isExact, boundary);
        case 'optional': case 'nullable': case 'default': case 'prefault': case 'readonly':
            return answerMembers(def.innerType, isExact, boundary);
        default: return [{ member: schema, exact: boundary }];
    }
}

export function validExample(schema: Schema, matches: (value: unknown) => boolean = () => true): { value: unknown } | undefined {
    const value = example(schema);
    if (value === unavailable || !accepts(schema, value)) return undefined;
    if (matches(value)) return { value };
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const def = (schema as core.$ZodTypes)._zod.def;
    if (def.type !== 'object') return undefined;
    const fields = value as Record<string, unknown>;
    // Branches can share a discriminator value or be subject to a check on an enclosing union.
    for (const [key, property] of Object.entries(def.shape)) {
        const original = fields[key];
        const alternatives = typeof original === 'number' ? [original + 1, original - 1] : [...(property._zod.values ?? [])];
        for (const alternative of alternatives) {
            if (alternative === original) continue;
            const candidate = { ...fields, [key]: alternative };
            if (accepts(schema, candidate) && matches(candidate)) return { value: candidate };
        }
    }
}

export function fixtureExample(
    schema: Schema,
    fixtures: readonly unknown[],
    matches: (value: unknown) => boolean = () => true,
): { value: unknown } | undefined {
    const { def } = (schema as core.$ZodTypes)._zod;
    const keys = def.type === 'object' ? Object.keys(def.shape) : [];
    let nearest: unknown;
    let bestOverlap = 0;
    for (const fixture of fixtures) {
        if (accepts(schema, fixture) && matches(fixture)) return { value: fixture };
        if (fixture && typeof fixture === 'object') {
            const overlap = keys.filter(key => Object.hasOwn(fixture, key)).length;
            if (overlap > bestOverlap) {
                nearest = fixture;
                bestOverlap = overlap;
            }
        }
    }
    if (bestOverlap > 0) {
        const filled = example(schema, new Set(), nearest);
        if (filled !== unavailable && accepts(schema, filled) && matches(filled)) return { value: filled };
    }
}

type ExactPart = { schema: Schema; value: unknown; path: Path };
export type Site = { path: Path; preservesUnknown: boolean; exact: ExactPart | undefined; strict: boolean };

/** A record's keys are user data. Probe the shape of its values instead. */
export function* objectSites(
    schema: Schema,
    value: unknown,
    isExact: (schema: Schema) => boolean,
    path: Path = [],
    inExactPart?: ExactPart,
): Generator<Site> {
    const exact = isExact(schema) ? { schema, value, path } : inExactPart;
    const child = (schema: Schema, value: unknown, path: Path) => objectSites(schema, value, isExact, path, exact);
    const { def } = (schema as core.$ZodTypes)._zod;
    switch (def.type) {
        case 'union': {
            const chosen = def.options.find(option => accepts(option, value));
            if (chosen) yield* child(chosen, value, path);
            break;
        }
        case 'object': {
            if (value === null || typeof value !== 'object' || Array.isArray(value)) break;
            const object = value as Record<string, unknown>;
            const catchall = def.catchall?._zod.def.type;
            if (!catchall || catchall === 'never' || catchall === 'any' || catchall === 'unknown') {
                yield { path, preservesUnknown: catchall === 'any' || catchall === 'unknown', exact, strict: catchall === 'never' };
            }
            for (const [key, field] of Object.entries(def.shape)) {
                if (Object.hasOwn(object, key)) yield* child(field, object[key], [...path, key]);
            }
            break;
        }
        case 'array': {
            if (Array.isArray(value)) {
                for (const [index, item] of value.entries()) yield* child(def.element, item, [...path, index]);
            }
            break;
        }
        case 'tuple':
            if (Array.isArray(value)) {
                for (const [index, item] of def.items.entries()) yield* child(item, value[index], [...path, index]);
            }
            break;
        case 'record':
            if (value && typeof value === 'object') {
                for (const [key, item] of Object.entries(value)) yield* child(def.valueType, item, [...path, key]);
            }
            break;
        case 'intersection':
            yield* child(def.left, value, path);
            yield* child(def.right, value, path);
            break;
        case 'lazy': yield* child((schema as core.$ZodLazy)._zod.innerType, value, path); break;
        case 'pipe':
            // Test the output shape at paths present in the original input.
            // The caller probes the full pipe with that input, including coercion.
            yield* child(def.in._zod.def.type === 'transform' ? def.out : def.in, value, path);
            break;
        case 'optional': case 'nullable': case 'default': case 'prefault': case 'catch': case 'nonoptional': case 'readonly':
            if (value !== null && value !== undefined) yield* child(def.innerType, value, path);
            break;
    }
}
