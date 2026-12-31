import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';
import * as m from 'zod/mini';
import { answerReader, createAnswerReadSchema, createStoredReadSchema, defineStoredReadProjection, exactAnswerPart, optionalAnswerSection } from './storedReadSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { createPluginJsonSchemaZodValueAdapter } from '../plugins/actions/jsonSchemaValidation.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';

describe('stored JSON schema derivation', () => {
    it('shares one stored projection for a resolved definition and its concrete schema', () => {
        let constructions = 0;
        const concrete = z.strictObject({ value: z.string().check(z.minLength(1)) });
        const definition = lazyZodSchema(() => { constructions++; return concrete; });
        const stored = createStoredReadSchema(definition);
        expect(constructions).toBe(0);
        expect(definition.parse({ value: 'kept' })).toEqual({ value: 'kept' });
        const projections = new Set([stored]);
        for (let index = 0; index < 100; index++) {
            projections.add(createStoredReadSchema(concrete));
            projections.add(createStoredReadSchema(definition));
        }
        expect(projections.size).toBe(1);
        expect(stored.parse({ value: 'kept', retired: true })).toEqual({ value: 'kept' });
        expect(definition.safeParse({ value: 'kept', retired: true }).success).toBe(false);
        expect(constructions).toBe(1);
    });

    it('retains an explicitly registered concrete read contract when the facade has an ordinary reader', () => {
        const concrete = defineStoredReadProjection(z.strictObject({ value: z.string() }),
            () => z.object({ value: z.string() }).check(z.refine(value => value.value === 'allowed')));
        const definition = lazyZodSchema(() => concrete);
        const ordinary = createStoredReadSchema(definition);
        definition.parse({ value: 'kept' });
        const custom = createStoredReadSchema(concrete);
        expect(ordinary.parse({ value: 'kept', retired: true })).toEqual({ value: 'kept' });
        expect(custom.safeParse({ value: 'kept', retired: true }).success).toBe(false);
        expect(custom.parse({ value: 'allowed', retired: true })).toEqual({ value: 'allowed' });
        expect(createStoredReadSchema(concrete)).toBe(custom);
    });

    it('does not replace an admitted concrete alias reader after late custom registration', () => {
        const concrete = z.strictObject({ value: z.string() });
        const definition = lazyZodSchema(() => concrete);
        const ordinary = createStoredReadSchema(definition);
        definition.parse({ value: 'kept' });
        const first = createStoredReadSchema(concrete);
        expect(first).toBe(ordinary);
        defineStoredReadProjection(concrete,
            () => z.object({ value: z.string() }).check(z.refine(value => value.value === 'late')));
        const second = createStoredReadSchema(concrete);
        expect(second).toBe(first);
        expect(second.parse({ value: 'kept', retired: true })).toEqual({ value: 'kept' });
    });

    it.each(['canonical', 'stored'] as const)('shares the native lazy definition when %s admission comes first', (first) => {
        let constructions = 0;
        const canonical = z.lazy(() => {
            const fallback = `definition-${++constructions}`;
            return z.strictObject({ value: z._default(z.string().check(z.minLength(1)), fallback) });
        });
        const stored = createStoredReadSchema(canonical);
        expect(constructions).toBe(0);
        const admitted = first === 'canonical' ? canonical : stored;
        expect(admitted.parse({})).toEqual({ value: 'definition-1' });
        // A stored reader projects the same canonical definition; it cannot
        // run the source factory again and select a different default/schema.
        expect(canonical.parse({})).toEqual({ value: 'definition-1' });
        expect(stored.parse({ retired: true })).toEqual({ value: 'definition-1' });
        expect(canonical.safeParse({ retired: true }).success).toBe(false);
        expect(stored.safeParse({ value: '' }).success).toBe(false);
        expect(createStoredReadSchema(canonical)).toBe(stored);
        expect(constructions).toBe(1);
    });
    it('retains a registered lazy hidden-parser projection under optional array composition without eager construction', () => {
        let constructions = 0;
        const shape = z.strictObject({ value: z.string().check(z.minLength(1)) });
        const canonical = defineStoredReadProjection(lazyZodSchema(() => {
            constructions++;
            return z.pipe(z.string(), z.transform(value => shape.parse(JSON.parse(value))));
        }), () => z.pipe(z.string(), z.transform(value => createStoredReadSchema(shape).parse(JSON.parse(value)))));
        const parent = z.strictObject({ items: z.array(z.optional(canonical)) });
        const stored = createStoredReadSchema(parent);
        expect(stored.parse({ items: [] })).toEqual({ items: [] });
        expect(constructions).toBe(0);
        expect(stored.parse({ items: ['{"value":"kept","retired":true}'] }))
            .toEqual({ items: [{ value: 'kept' }] });
        expect(() => parent.parse({ items: ['{"value":"kept","retired":true}'] })).toThrow();
        expect(() => stored.parse({ items: ['{"value":"","retired":true}'] })).toThrow();
        expect(constructions).toBe(1);
    });

    it('preserves declared propertyless JSON bags while projecting surrounding stored object fields', () => {
        const schema = createPluginJsonSchemaZodValueAdapter({ type: 'object', properties: {
            explicit: { type: 'object', additionalProperties: true }, implicit: { type: 'object' },
            explicitEmpty: { type: 'object', properties: {}, additionalProperties: true },
            implicitEmpty: { type: 'object', properties: {} },
            closedEmpty: { type: 'object', properties: {}, additionalProperties: false },
        }, required: ['explicit', 'implicit', 'explicitEmpty', 'implicitEmpty', 'closedEmpty'], additionalProperties: false });
        const values = { explicit: { arbitrary: { kept: true } }, implicit: { other: ['kept'] },
            explicitEmpty: { arbitrary: { kept: true } }, implicitEmpty: { other: ['kept'] }, closedEmpty: {} };
        expect(createStoredReadSchema(schema).parse({ ...values, retired: true, closedEmpty: { retired: true } })).toEqual(values);
        expect(schema.safeParse({ ...values, retired: true }).success).toBe(false);
        expect(schema.safeParse({ ...values, closedEmpty: { retired: true } }).success).toBe(false);
    });
    it('does not interpret Object prototype members as declared stored fields', () => {
        const schema = createPluginJsonSchemaZodValueAdapter({ type: 'object', properties: { name: { type: 'string' } },
            required: ['name'], additionalProperties: false });
        const annotated = { name: 'kept', constructor: {}, toString: {} };
        expect(createStoredReadSchema(schema).parse(annotated)).toEqual({ name: 'kept' });
        expect(schema.safeParse(annotated).success).toBe(false);
    });
    it('retains prototype-spelled keys when a declared JSON map owns their values', () => {
        const schema = createPluginJsonSchemaZodValueAdapter({ type: 'object', additionalProperties: {
            type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false,
        } });
        const canonical = JSON.parse('{"__proto__":{"label":"kept"},"constructor":{"label":"other"}}');
        expect(schema.parse(canonical)).toEqual(canonical);
        const annotated = JSON.parse('{"__proto__":{"label":"kept","retired":true},"constructor":{"label":"other","retired":true}}');
        const read = createStoredReadSchema(schema).parse(annotated);
        expect(read).toEqual(canonical);
        expect(Object.hasOwn(read, '__proto__')).toBe(true);
        expect(schema.safeParse(annotated).success).toBe(false);
    });
    it('preserves native default factories and independent mutable default values', () => {
        let generated = 0;
        const stored = createStoredReadSchema(z.strictObject({
            id: z._default(z.string(), () => String(++generated)),
            values: z._default(z.array(z.string()), []),
        }));
        expect(stored.parse({ id: 'present', values: ['kept'] })).toEqual({ id: 'present', values: ['kept'] });
        expect(generated).toBe(0);
        const first = stored.parse({});
        const second = stored.parse({});
        expect(first.id).toBe('1');
        expect(second.id).toBe('2');
        first.values.push('changed');
        expect(second.values).toEqual([]);
        expect(stored.safeParse({ id: 123 }).success).toBe(false);
    });
    it('admits only present defaulted fields when projecting a stored object', () => {
        let firstConstructions = 0;
        let secondConstructions = 0;
        const first = lazyZodSchema(() => {
            firstConstructions++;
            return z.strictObject({ value: z.string().check(z.minLength(1)) });
        });
        const second = lazyZodSchema(() => {
            secondConstructions++;
            return z.strictObject({ value: z.string().check(z.minLength(1)) });
        });
        const canonical = z.strictObject({
            first: z._default(first, { value: 'first' }),
            second: z._default(second, { value: 'second' }),
        });
        const stored = createStoredReadSchema(canonical);
        expect(stored.parse({})).toEqual({ first: { value: 'first' }, second: { value: 'second' } });
        expect([firstConstructions, secondConstructions]).toEqual([0, 0]);
        expect(stored.parse({ first: { value: 'kept', extra: true } })).toEqual({
            first: { value: 'kept' }, second: { value: 'second' },
        });
        expect([firstConstructions, secondConstructions]).toEqual([1, 0]);
        expect(stored.safeParse({ first: { value: '' } }).success).toBe(false);
        expect(canonical.safeParse({ first: { value: 'kept', extra: true } }).success).toBe(false);
    });
    it('keeps composed Mini read projections cold until present data needs admission', () => {
        let canonicalConstructions = 0;
        const canonical = lazyZodSchema(() => {
            canonicalConstructions++;
            return z.strictObject({ value: z.string().check(z.trim(), z.minLength(1)) });
        });
        const stored = createStoredReadSchema(canonical);
        const optional = z.optional(stored);
        const repeated = z.array(stored);
        const parent = z.strictObject({ item: z._default(optional, { value: 'fallback' }) });
        expect(parent.parse({})).toEqual({ item: { value: 'fallback' } });
        expect(canonicalConstructions).toBe(0);

        expect(repeated.parse([{ value: ' kept ', extra: true }])).toEqual([{ value: 'kept' }]);
        expect(parent.safeParse({ item: { value: '' } }).success).toBe(false);
        expect(canonical.safeParse({ value: 'kept', extra: true }).success).toBe(false);
        expect(canonicalConstructions).toBe(1);
        expect(createStoredReadSchema(canonical)).toBe(stored);

        const concreteRead = z.object({ value: z.string().check(z.trim(), z.minLength(1)) });
        const projected = z.object({ first: stored, optional, repeated });
        const expected = z.object({ first: concreteRead, optional: z.optional(concreteRead), repeated: z.array(concreteRead) });
        for (const target of ['draft-7', 'draft-2020-12'] as const) {
            for (const io of ['input', 'output'] as const) {
                expect(z.toJSONSchema(projected, { target, io })).toEqual(z.toJSONSchema(expected, { target, io }));
            }
        }
    });
    it('drops passthrough object extras but preserves declared map data', () => {
        const input = z.looseObject({ fields: z.record(z.string(), z.unknown()) });
        expect(createStoredReadSchema(input).parse({ fields: { arbitrary: { retained: true } }, extra: true }))
            .toEqual({ fields: { arbitrary: { retained: true } } });
    });
    it('drops nested object extras without weakening required fields, refinements or inputs', () => {
        const input = z.strictObject({
            ref: asProtocolZod(PluginContributionIdentityV1Schema),
            entries: z.record(z.string(), z.discriminatedUnion('kind', [
                z.strictObject({ kind: z.literal('value'), value: z.unknown() }),
                z.strictObject({ kind: z.literal('context'), slot: z.string().check(z.minLength(1)) }),
            ])),
        }).check(z.refine(value => Object.keys(value.entries).length > 0));
        const stored = createStoredReadSchema(input);
        const canonical = { ref: { pluginId: 'happier.checks', localId: 'summary' }, entries: {
            first: { kind: 'context', slot: 'session' }, second: { kind: 'value', value: { arbitrary: 1 } },
        } };
        const raw = { ...canonical, savedBy: 'stray', ref: { ...canonical.ref, extra: true }, entries: {
            ...canonical.entries, first: { ...canonical.entries.first, extra: true },
        } };
        expect(stored.parse(raw)).toEqual(canonical);
        expect(raw).toHaveProperty('savedBy', 'stray');
        expect(input.safeParse(raw).success).toBe(false);
        expect(stored.safeParse({ ...raw, ref: { pluginId: 'happier.checks', extra: true } }).success).toBe(false);
        expect(stored.safeParse({ ...raw, entries: {} }).success).toBe(false);
    });
});

it('constructs a captured custom reader on demand without weakening admission', () => {
    const canonical = z.strictObject({ value: z.string().check(z.trim(), z.minLength(1)) }).check(z.refine(value => value.value !== 'forbidden'));
    let readProjectionReady = false;
    defineStoredReadProjection(canonical, () => {
        readProjectionReady = true;
        return z.core.clone(canonical, { ...canonical._zod.def, catchall: undefined });
    });

    const stored = createStoredReadSchema(canonical);
    expect(readProjectionReady).toBe(false);
    expect(createStoredReadSchema(canonical)).toBe(stored);

    // A later registration cannot replace the read contract already selected.
    defineStoredReadProjection(canonical, () => z.strictObject({ value: z.literal('late') }));
    const raw = { value: ' kept ', extra: true };
    expect(canonical.safeParse(raw).success).toBe(false);
    expect(stored.parse(raw)).toEqual({ value: 'kept' });
    expect(readProjectionReady).toBe(true);
    expect(createStoredReadSchema(canonical)).toBe(stored);
    expect(() => stored.parse({ value: 'forbidden' })).toThrow(z.core.$ZodError);
    const refused = stored.safeParse({ value: 'forbidden' });
    expect(refused.success).toBe(false);
    if (!refused.success) expect(refused.error.issues).toMatchObject([{ code: 'custom', path: [] }]);
});

it('projects deferred Mini and Core readers with their concrete reference identity', () => {
    const mini = m.strictObject({ value: m.string().check(m.minLength(1)) });
    const miniRead = m.object({ value: m.string().check(m.minLength(1)) })
        .register(z.globalRegistry, { id: 'StoredReadMiniProjection', title: 'Mini read' });
    const core = new z.core.$ZodObject({
        type: 'object',
        shape: { value: new z.core.$ZodString({ type: 'string', checks: [] }) },
        catchall: new z.core.$ZodNever({ type: 'never' }),
    });
    const coreRead = new z.core.$ZodObject({
        type: 'object',
        shape: { value: new z.core.$ZodString({ type: 'string', checks: [] }) },
    });
    z.globalRegistry.add(coreRead, { title: 'Core read' });

    for (const [canonical, concreteRead] of [[mini, miniRead], [core, coreRead]] as const) {
        defineStoredReadProjection(canonical, () => concreteRead);
        const stored = createStoredReadSchema(canonical);
        expect(createStoredReadSchema(canonical)).toBe(stored);
        const actual = z.object({ first: stored, second: stored, repeated: z.array(stored) });
        const expected = z.object({ first: concreteRead, second: concreteRead, repeated: z.array(concreteRead) });
        for (const target of ['draft-7', 'draft-2020-12'] as const) {
            for (const io of ['input', 'output'] as const) {
                expect(z.toJSONSchema(actual, { target, io })).toEqual(z.toJSONSchema(expected, { target, io }));
            }
        }
        const raw = { value: 'kept', extra: true };
        expect(z.core.parse(stored, raw)).toEqual(z.core.parse(concreteRead, raw));
        const refused = z.core.safeParse(stored, { value: 42 });
        const expectedRefusal = z.core.safeParse(concreteRead, { value: 42 });
        expect(refused.success).toBe(false);
        if (!refused.success && !expectedRefusal.success) {
            expect(refused.error.constructor).toBe(expectedRefusal.error.constructor);
            expect(refused.error.issues).toEqual(expectedRefusal.error.issues);
        }
        expect(Reflect.get(stored, 'optional')).toBeUndefined();
    }

    const atomic = z.string().check(z.minLength(1), z.describe('Atomic value'));
    const structural = z.strictObject({ nested: z.strictObject({ value: z._default(atomic, 'fallback') }) });
    const structuralRead = z.object({ nested: z.object({ value: z._default(atomic, 'fallback') }) });
    for (const [canonical, concreteRead] of [[atomic, atomic], [structural, structuralRead]] as const) {
        const stored = createStoredReadSchema(canonical);
        expect(createStoredReadSchema(canonical)).toBe(stored);
        for (const target of ['draft-7', 'draft-2020-12'] as const) {
            for (const io of ['input', 'output'] as const) {
                expect(z.toJSONSchema(stored, { target, io })).toEqual(z.toJSONSchema(concreteRead, { target, io }));
            }
        }
    }
    expect(createStoredReadSchema(atomic).parse('kept')).toBe('kept');
    expect(createStoredReadSchema(structural).parse({ nested: { extra: true }, extra: true }))
        .toEqual({ nested: { value: 'fallback' } });

    type RecursiveRead = { value: string; next?: RecursiveRead };
    const recursive: z.ZodMiniType<RecursiveRead> = z.lazy(() => z.strictObject({
        value: z.string(), next: z.optional(recursive),
    }));
    const recursiveRead: z.ZodMiniType<RecursiveRead> = z.lazy(() => z.object({
        value: z.string(), next: z.optional(recursiveRead),
    }));
    for (const target of ['draft-7', 'draft-2020-12'] as const) {
        for (const io of ['input', 'output'] as const) {
            expect(z.toJSONSchema(createStoredReadSchema(recursive), { target, io }))
                .toEqual(z.toJSONSchema(recursiveRead, { target, io }));
        }
    }
    expect(createStoredReadSchema(recursive).parse({ value: 'a', next: { value: 'b', extra: true } }))
        .toEqual({ value: 'a', next: { value: 'b' } });
});

describe('answers of a newer Home', () => {
    it('reads stored data of a marked part through the projection of that part', () => {
        const versions = z.union([z.tuple([z.literal(1)]), z.tuple([z.literal(1), z.literal(2)])]);
        const marked = exactAnswerPart(defineStoredReadProjection(versions, () => z.pipe(
            z.transform((value: unknown) => Array.isArray(value) ? value.filter(version => version <= 2) : value), versions,
        )));
        const schema = z.strictObject({ versions: marked });
        expect(createStoredReadSchema(schema).parse({ versions: [1, 2, 3], extra: true })).toEqual({ versions: [1, 2] });
        expect(createStoredReadSchema(schema.shape.versions).parse([1, 2, 3])).toEqual([1, 2]);
        expect(answerReader(schema).safeParse({ versions: [1, 2, 3] }).success).toBe(false);
    });

    it('keeps an exact part registered by a lazy definition', () => {
        const part = lazyDefinition(() => exactAnswerPart(z.strictObject({ kind: z.literal('known') })));
        const answer = answerReader(z.strictObject({ part }));
        expect(part.safeParse({ kind: 'known', extra: true }).success).toBe(false);
        expect(answer.safeParse({ part: { kind: 'known' }, extra: true })).toEqual({
            success: true, data: { part: { kind: 'known' } },
        });
        expect(answer.safeParse({ part: { kind: 'known', extra: true } }).success).toBe(false);
    });

    it.each(['unmarked', 'marked'] as const)('keeps a marked answer exact when the %s answer is read first', first => {
        const part = z.strictObject({ kind: z.literal('known') });
        const unmarked = answerReader(z.strictObject({ part }));
        const marked = answerReader(lazyZodSchema(() => z.strictObject({ part: exactAnswerPart(part) })));
        const future = { part: { kind: 'known', extra: true } };
        if (first === 'unmarked') expect(unmarked.parse(future)).toEqual({ part: { kind: 'known' } });
        expect(part.safeParse(future.part).success).toBe(false);
        expect(marked.safeParse(future).success).toBe(false);
        expect(unmarked.parse(future)).toEqual({ part: { kind: 'known' } });
    });

    it('keeps reference identity in the published schema when a part is marked', () => {
        const part = lazyZodSchema(() => z.strictObject({ kind: z.literal('known') }).check(z.refine(() => true)));
        const plain = z.strictObject({ one: part, two: part, three: part });
        const marked = z.strictObject({ one: exactAnswerPart(part), two: part, three: exactAnswerPart(part) });
        const json = (schema: typeof plain) => JSON.stringify(z.toJSONSchema(schema, { reused: 'ref' }));
        expect(json(marked)).toBe(json(plain));
    });

    it('keeps a marked lazy union intact when its containing union retries', () => {
        const part = lazyDefinition(() => exactAnswerPart(z.union([
            z.strictObject({ kind: z.literal('proof'), token: z.string() }),
            z.strictObject({ kind: z.literal('denied') }),
        ])));
        const answer = answerReader(z.union([part, z.strictObject({ kind: z.literal('local') })]));
        expect(answer.parse({ kind: 'local', extra: true })).toEqual({ kind: 'local' });
        expect(answer.safeParse({ kind: 'proof', token: 'valid', extra: true }).success).toBe(false);
    });

    it('keeps reflection exact and builds the tolerant projection only after the first refusal', () => {
        let constructions = 0;
        let projections = 0;
        let checks = 0;
        const source = lazyZodSchema(() => {
            constructions += 1;
            return z.strictObject({ items: z.array(z.strictObject({ id: z.string() })) }).check(
                z.refine(() => { checks += 1; return true; }),
            );
        });
        defineStoredReadProjection(source, () => {
            projections += 1;
            return z.object({ items: z.array(z.object({ id: z.string() })) });
        });
        const wrapped = createAnswerReadSchema(source);
        expect(constructions).toBe(0);
        const exact = { items: [{ id: 'existing' }] };
        expect(wrapped.parse(exact)).toEqual(exact);
        expect(constructions).toBe(1);
        expect(projections).toBe(0);
        expect(checks).toBe(1);
        expect(wrapped._zod.def).toBe(source._zod.def);
        expect(wrapped.shape.items).toBe(source.shape.items);
        expect(JSON.stringify(z.toJSONSchema(wrapped))).toBe(JSON.stringify(z.toJSONSchema(source)));
        const future = { items: [{ id: 'existing', rowExtra: true }], rootExtra: true };
        expect(wrapped.parse(future)).toEqual(exact);
        expect(answerReader(source).parse(future)).toEqual(exact);
        expect(projections).toBe(1);
    });

    it('reads additive fields after callers have used the exact schema methods', async () => {
        const source = lazyZodSchema(() => z.strictObject({ id: z.string() }));
        const exact = { id: 'existing' };
        const future = { ...exact, additive: true };

        expect(source.parse(exact)).toEqual(exact);
        expect(source.safeParse(future).success).toBe(false);
        await expect(source.parseAsync(future)).rejects.toThrow();
        expect((await source.safeParseAsync(future)).success).toBe(false);

        const answer = createAnswerReadSchema(source);
        for (const method of ['parse', 'safeParse', 'parseAsync', 'safeParseAsync'] as const) {
            expect(Object.getOwnPropertyDescriptor(answer, method)).toMatchObject({
                configurable: true,
                writable: true,
            });
        }
        expect(answer.parse(future)).toEqual(exact);
        expect(answer.safeParse(future)).toEqual({ success: true, data: exact });
        await expect(answer.parseAsync(future)).resolves.toEqual(exact);
        await expect(answer.safeParseAsync(future)).resolves.toEqual({ success: true, data: exact });
        expect(source.safeParse(future).success).toBe(false);
    });

    it('uses the original input and a fresh issue list after a checked object has refused it', async () => {
        const source = z.strictObject({ value: z.string().check(z.trim()) }).check(
            z.refine(async value => value.value === 'admitted', { message: 'refused value' }),
        );
        const wrapped = createAnswerReadSchema(source);
        expect(await wrapped.parseAsync({ value: ' admitted ', extra: true })).toEqual({ value: 'admitted' });
        const refused = await wrapped.safeParseAsync({ value: 'refused', extra: true });
        expect(refused.success ? [] : refused.error.issues).toMatchObject([{ code: 'custom', message: 'refused value' }]);
    });

    it('keeps three untagged union members distinct and reflects their existing options', () => {
        const source = z.union([
            z.strictObject({ id: z.string(), nested: z.strictObject({ value: z.string() }) }),
            z.strictObject({ id: z.string(), cursor: z.string() }),
            z.strictObject({ id: z.string(), issue: z.literal('refused') }),
        ]);
        const wrapped = createAnswerReadSchema(source);
        expect(wrapped.def.options).toBe(source.def.options);
        expect(JSON.stringify(z.toJSONSchema(wrapped))).toBe(JSON.stringify(z.toJSONSchema(source)));
        for (const [exact, extra] of [
            [{ id: 'a', nested: { value: 'kept' } }, { nested: { value: 'kept', nestedExtra: true } }],
            [{ id: 'b', cursor: 'next' }, {}],
            [{ id: 'c', issue: 'refused' }, {}],
        ]) {
            const future = { ...exact, ...extra, rootExtra: true };
            expect(wrapped.parse(future)).toEqual(exact);
            expect(wrapped.parse(future)).toEqual(answerReader(source).parse(future));
        }
    });

    it('composes wrapped definitions while keeping exact children and native discriminators', () => {
        const proof = exactAnswerPart(z.strictObject({ token: z.string() }));
        const known = z.strictObject({
            kind: z.literal('known'), row: z.strictObject({ id: z.string() }), proof: z.optional(proof),
        });
        const wrapped = createAnswerReadSchema(known);
        const other = z.strictObject({ kind: z.literal('other') });
        const exact = { kind: 'known', row: { id: 'value' } };
        const future = { ...exact, row: { ...exact.row, rowExtra: true }, rootExtra: true };
        expect(z.array(wrapped).parse([future])).toEqual([exact]);
        expect(z.union([wrapped, other]).parse(future)).toEqual(exact);
        expect(z.discriminatedUnion('kind', [wrapped, other]).parse(future)).toEqual(exact);
        expect(createAnswerReadSchema(z.extend(wrapped, { next: z.string() })).parse({ ...future, next: 'page' }))
            .toEqual({ ...exact, next: 'page' });
        expect(wrapped.shape.row).toBe(known.shape.row);
        expect(wrapped.shape.row.safeParse(future.row).success).toBe(false);
        const enclosing = createAnswerReadSchema(z.strictObject({ values: z.array(wrapped) }));
        expect(enclosing.parse({ values: [future], envelopeExtra: true })).toEqual({ values: [exact] });
        expect(enclosing.safeParse({ values: [{ ...future, proof: { token: 'proof', extra: true } }] }).success)
            .toBe(false);
        const moreSpecific = z.strictObject({ ...known.shape, evidence: z.string() });
        const plainUnion = createAnswerReadSchema(z.union([wrapped, moreSpecific, other]));
        expect(plainUnion.parse({ ...exact, evidence: 'present' })).toEqual({ ...exact, evidence: 'present' });
        expect(plainUnion.parse({ ...future, evidence: 'present' })).toEqual({ ...exact, evidence: 'present' });
    });

    it('leaves an unknown field of a closed part out and keeps what open objects carry', () => {
        const answer = z.looseObject({ row: z.strictObject({ id: z.string(), viewer: z.optional(z.strictObject({ unread: z.boolean() })) }) });
        const read = answerReader(answer);
        expect(read.parse({ row: { id: 'a', viewer: { unread: true, later: 1 }, later: 2 }, undeclared: 3 }))
            .toEqual({ row: { id: 'a', viewer: { unread: true } }, undeclared: 3 });
        expect(answer.safeParse({ row: { id: 'a', later: 2 } }).success).toBe(false);
        expect(createStoredReadSchema(answer).parse({ row: { id: 'a' }, undeclared: 3 })).toEqual({ row: { id: 'a' } });
    });

    it('keeps a known field that only a later closed member declares', () => {
        const read = answerReader(z.array(z.union([
            z.strictObject({ status: z.literal('ok') }), z.strictObject({ status: z.literal('ok'), until: z.number() }),
        ])));
        expect(read.parse([{ status: 'ok', until: 5 }, { status: 'ok', later: 1 }])).toEqual([{ status: 'ok', until: 5 }, { status: 'ok' }]);
    });

    it('never reads an unreadable full form as a smaller one', () => {
        const read = answerReader(z.union([
            z.strictObject({ status: z.literal('accepted'), id: z.string() }),
            z.strictObject({ status: z.literal('accepted'), id: z.string(), failure: z.enum(['expired']) }),
            z.strictObject({ status: z.literal('refused'), reason: z.string() }),
        ]));
        const accepted = { status: 'accepted', id: 'm1' };
        expect(read.parse({ ...accepted, later: 1 })).toEqual(accepted);
        expect(read.parse({ ...accepted, failure: 'expired', later: 1 })).toEqual({ ...accepted, failure: 'expired' });
        expect(read.safeParse({ ...accepted, failure: 'newer word' }).success).toBe(false);
        // A form with another tag is no fuller version of this one: its field name is free here.
        expect(read.parse({ ...accepted, reason: 'later' })).toEqual(accepted);
    });

    it('compares the forms of a nested union with the fuller forms beside it', () => {
        const id = z.string();
        const read = answerReader(z.union([
            z.discriminatedUnion('status', [
                z.discriminatedUnion('status', [
                    z.strictObject({ status: z.literal('accepted'), id }), z.strictObject({ status: z.literal('expired'), id }),
                ]),
                z.strictObject({ status: z.literal('refused'), id }),
            ]),
            z.strictObject({ status: z.enum(['accepted', 'repeated']), id, failure: z.enum(['expired']) }),
            z.strictObject({ status: z.literal('replied'), id, text: z.string() }),
        ]));
        const accepted = { status: 'accepted', id: 'm1' };
        expect(read.parse({ ...accepted, later: 1 })).toEqual(accepted);
        expect(read.parse({ ...accepted, failure: 'expired', later: 1 })).toEqual({ ...accepted, failure: 'expired' });
        expect(read.safeParse({ ...accepted, failure: 'newer word' }).success).toBe(false);
        // 'repeated' and 'replied' are different answers, so the name of the other's field is free here.
        expect(read.parse({ status: 'repeated', id: 'm1', failure: 'expired', text: 'later' }))
            .toEqual({ status: 'repeated', id: 'm1', failure: 'expired' });
    });

    it('reads exact parts inside objects, unions and lazy schemas', () => {
        const proof = () => z.strictObject({ sessionId: z.string() });
        const known = { sessionId: 's1' };
        const unknown = { ...known, later: true };
        const union = z.discriminatedUnion('status', [
            z.strictObject({ status: z.literal('available'), proof: exactAnswerPart(proof()) }),
            z.strictObject({ status: z.literal('unavailable') }),
        ]);
        const cases = [
            [exactAnswerPart(proof()), known, unknown],
            [union, { status: 'available', proof: known }, { status: 'available', proof: unknown }],
            [z.lazy(() => exactAnswerPart(proof())), known, unknown],
            [exactAnswerPart(lazyZodSchema(proof)), known, unknown],
        ] as const;
        for (const [part, allowed, refused] of cases) {
            const read = answerReader(z.strictObject({ part }));
            expect(read.parse({ part: allowed, later: true })).toEqual({ part: allowed });
            expect(read.safeParse({ part: refused, later: true }).success).toBe(false);
        }
    });

    it('parses a known frame once and retains the original result', () => {
        let parses = 0;
        const frame = z.strictObject({ revision: z.number() }).check(z.check(() => { parses += 1; }));
        const read = answerReader(frame);
        for (let revision = 0; revision < 100; revision += 1) {
            expect(read.parse({ revision })).toEqual({ revision });
        }
        expect(parses).toBe(100);
    });

    it('refuses an unknown word, except in a part that only presents', () => {
        const access = z.strictObject({ level: z.enum(['view', 'edit']) });
        const read = answerReader(z.strictObject({ access: z.optional(access), badge: optionalAnswerSection(access) }));
        expect(read.safeParse({ access: { level: 'supervised' } }).success).toBe(false);
        expect(read.parse({ access: { level: 'view' }, badge: { level: 'supervised' } })).toEqual({ access: { level: 'view' } });
        expect(read.parse({ badge: { level: 'edit', later: 1 } })).toEqual({ badge: { level: 'edit' } });
    });
});
