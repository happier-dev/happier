import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { Session } from 'node:inspector/promises';
import { z } from 'zod/mini';
import { Ajv } from 'ajv';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';

import * as ProtocolPublic from '../../index.js';

import { AutomationIdV1Schema } from '../../automations/automationIdV1.js';
import { QualifiedConnectedAccountRefSchema } from '../../connect/qualifiedConnectedAccountPersistence.js';
import { AgentPermissionIntentV1Schema } from '../../runtime/permissionIntentV1.js';
import { SessionIdSchema } from '../../sessions/idsV1.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { validateExecutionRunProfileResult } from '../../execution/runs/resultContract.js';
import { WorkflowActionOutputSchemasV1 } from '../../workflows/actionsV1.js';
import { PluginContributionIdentityV1Schema } from '../contributionIdentity.js';
import { PluginTargetedContributionSelectionV1Schema } from '../ui/targetedContributions.js';
import * as protocolComposableKernel from './jsonSchemaValidation.js';
import { createProtocolComposableSchema, createProtocolStoredReadSchema, ProtocolValidationError } from './protocolComposableSchema.js';
import { LaunchProfileIdV2ProtocolSchema } from '../../profiles/v2/profileId.js';
import { compileProtocolJsonSchema } from './jsonSchemaCompiler.js';
import { PluginJsonSchemaV2Schema } from '../contributions/publicTypes.js';
import {
  compilePluginJsonSchema,
  cloneStrictPluginJsonValue,
  createPluginJsonSchemaZodObjectAdapter,
  defineProtocolJsonValue,
  defineProtocolLiteral,
  defineProtocolNumber,
  defineProtocolObject,
  defineProtocolString,
  defineProtocolUnion,
  defineProtocolUniqueArray,
  defineProtocolUtf8String,
  isValidPluginJsonSchemaValue,
  normalizePluginJsonSchema,
  preparePluginJsonSchema,
  rehydrateCanonicalProtocolComposableSchema,
  type ProtocolComposableSchema,
  type ProtocolJsonValue,
} from './jsonSchemaValidation';

function deepSortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepSortObjectKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, deepSortObjectKeys(child)]),
  );
}

describe('plugin JSON Schema validation policy', () => {
  it('preserves required, nullable and foreign optional boundaries during object construction', () => {
    const field = defineProtocolString();
    const optional = field.optional();
    let foreignProbes = 0;
    // Structural copies model separately bundled SDK schemas. Their projection
    // cannot reveal optionality; their real parser remains authoritative.
    const foreign = { ...optional, safeParse(value: unknown) {
      if (value === undefined) foreignProbes += 1;
      return optional.safeParse(value);
    } };
    const schema = defineProtocolObject({ name: field, nullable: field.nullable(),
      optional, foreign }, { policy: 'closed' });
    expect(foreignProbes).toBe(1);
    expect(schema.jsonSchema.required).toEqual(['name', 'nullable']);
    const value = { name: 'current', nullable: null };
    expect(schema.parse(value)).toEqual(value);
    expect(schema.parse({ ...value, optional: 'present', foreign: 'copied' }))
      .toEqual({ ...value, optional: 'present', foreign: 'copied' });
    expect(schema.safeParse({ nullable: null }).success).toBe(false);
    expect(schema.safeParse({ name: 'current' }).success).toBe(false);
    expect(schema.safeParse({ ...value, extra: true }).success).toBe(false);
    expect(createProtocolStoredReadSchema(schema).parse({ ...value, extra: true })).toEqual(value);
  });

  it('reuses validated owned schema snapshots without trusting new immutable or copied inputs', () => {
    const raw = JSON.parse(JSON.stringify(defineProtocolObject({ authority: defineProtocolLiteral('first') },
      { policy: 'closed' }).jsonSchema)) as { properties: { authority: { const: string } } };
    const owned = cloneStrictPluginJsonValue(raw, 'schema');
    if (!owned || typeof owned !== 'object' || Array.isArray(owned)) throw new Error('Expected owned schema');
    const first = rehydrateCanonicalProtocolComposableSchema(owned);
    expect(first?.safeParse({ authority: 'first' }).success).toBe(true);
    const parses = vi.spyOn(PluginJsonSchemaV2Schema, 'safeParse');
    try {
      for (let index = 0; index < 100; index += 1) expect(rehydrateCanonicalProtocolComposableSchema(owned)).toBe(first);
      expect(parses.mock.calls.length).toBe(0);
      // A copy is re-read as strict JSON; its text is the admitted document's, so admission is not repeated.
      const copied = { ...owned };
      expect(rehydrateCanonicalProtocolComposableSchema(copied)?.safeParse({ authority: 'first' }).success).toBe(true);
      expect(parses.mock.calls.length).toBe(0);
      parses.mockClear();
      const frozen = Object.freeze({ ...raw });
      expect(rehydrateCanonicalProtocolComposableSchema(frozen)?.safeParse({ authority: 'first' }).success).toBe(true);
      raw.properties.authority.const = 'replacement';
      const changed = rehydrateCanonicalProtocolComposableSchema(frozen);
      expect(changed?.safeParse({ authority: 'first' }).success).toBe(false);
      expect(changed?.safeParse({ authority: 'replacement' }).success).toBe(true);
      expect(parses.mock.calls.length).toBeGreaterThan(0);
      const invalid = cloneStrictPluginJsonValue({ type: 'unsupported' }, 'schema');
      if (!invalid || typeof invalid !== 'object' || Array.isArray(invalid)) throw new Error('Expected owned invalid schema');
      parses.mockClear();
      expect(rehydrateCanonicalProtocolComposableSchema(invalid)).toBeNull();
      expect(parses.mock.calls.length).toBeGreaterThan(0);
      expect(first?.safeParse({ authority: 'first' }).success).toBe(true);
    } finally { parses.mockRestore(); }
  });
  it('reuses executable semantics for unchanged normalized schemas without retaining mutable input semantics', () => {
    const mutable = JSON.parse(JSON.stringify(defineProtocolObject({
      authority: defineProtocolLiteral('first'),
    }, { policy: 'closed' }).jsonSchema)) as { properties: { authority: { const: string } } };
    const first = rehydrateCanonicalProtocolComposableSchema(mutable);
    expect(first?.safeParse({ authority: 'first' }).success).toBe(true);
    // A warm admission retains one parser tree rather than reconstructing all
    // of its child schemas at each operation-currentness checkpoint.
    expect(rehydrateCanonicalProtocolComposableSchema(mutable)).toBe(first);
    expect(rehydrateCanonicalProtocolComposableSchema(normalizePluginJsonSchema(mutable))).toBe(first);

    mutable.properties.authority.const = 'replacement';
    const replacement = rehydrateCanonicalProtocolComposableSchema(mutable);
    expect(replacement).not.toBe(first);
    expect(replacement?.safeParse({ authority: 'first' }).success).toBe(false);
    expect(replacement?.safeParse({ authority: 'replacement' }).success).toBe(true);
    expect(first?.safeParse({ authority: 'first' }).success).toBe(true);
  });

  it('shares one compiled validator across preparations of an admitted immutable schema', () => {
    const schema = {
      type: 'object', properties: { authority: { type: 'integer', minimum: 1 } },
      required: ['authority'], additionalProperties: false,
    };
    const first = preparePluginJsonSchema(schema);
    const repeated = preparePluginJsonSchema(schema);

    expect(repeated.validate).toBe(first.validate);
    expect(repeated.jsonSchema).toBe(first.jsonSchema);
    expect(compilePluginJsonSchema(schema)).toBe(first.validate);
    expect(compileProtocolJsonSchema(first.jsonSchema, 'draft-07')).toBe(first.validate);
    const native = compileProtocolJsonSchema(first.jsonSchema, 'draft-2020-12');
    expect(native).not.toBe(first.validate);
    expect(compileProtocolJsonSchema(first.jsonSchema, 'draft-2020-12')).toBe(native);
    for (const validate of [first.validate, repeated.validate, native]) {
      expect(isValidPluginJsonSchemaValue(validate, { authority: 1 })).toBe(true);
      expect(isValidPluginJsonSchemaValue(validate, { authority: 0 })).toBe(false);
      expect(isValidPluginJsonSchemaValue(validate, { authority: 1, extra: true })).toBe(false);
    }
  });

  it('keeps the cold Action validator independent of optional recovery shape size', () => {
    const build = (choices: number) => preparePluginJsonSchema({
      type: 'object',
      required: ['task'],
      additionalProperties: false,
      properties: {
        task: { const: 'review' },
        recovery: { anyOf: Array.from({ length: choices }, (_, attempt) => ({
          type: 'object', properties: { attempt: { const: attempt } },
          required: ['attempt'], additionalProperties: false,
        })) },
      },
    });
    const small = build(2);
    const large = build(64);
    // The initial Action calls the recovery validator only when recovery is present.
    expect(large.validate.toString().length).toBe(small.validate.toString().length);
    expect(large.validate({ task: 'review' })).toBe(true);
    expect(large.validate({ task: 'review', recovery: { attempt: 63 } })).toBe(true);
    expect(large.validate({ task: 'review', recovery: { attempt: 64 } })).toBe(false);
    expect(large.validate({ task: 'review', recovery: { attempt: 63, extra: true } })).toBe(false);
    expect(large.validate({ recovery: { attempt: 63 } })).toBe(false);
    expect(large.validate({ task: 'review', extra: true })).toBe(false);
  });

  it('separates optional shapes that point inside the schema', () => {
    const build = (choices: number) => preparePluginJsonSchema({
      type: 'object',
      required: ['value'],
      additionalProperties: false,
      properties: {
        value: { definitions: { json: { anyOf: [{ type: 'string' },
          { type: 'array', items: { $ref: '#/properties/value/definitions/json' } }] } },
          $ref: '#/properties/value/definitions/json' },
        recovery: { definitions: { node: { type: 'object', additionalProperties: false, properties: {
          value: { $ref: '#/properties/value/definitions/json' },
          next: { $ref: '#/properties/recovery/definitions/node' } } } },
          anyOf: [{ $ref: '#/properties/recovery/definitions/node' },
            ...Array.from({ length: choices }, (_, attempt) => ({ const: attempt }))] },
      },
    });
    const large = build(64);
    // An unused shape of any size stays out of the function every call runs.
    expect(large.validate.toString().length).toBe(build(2).validate.toString().length);
    expect(large.validate({ value: ['a', ['b']] })).toBe(true);
    expect(large.validate({ value: ['a', [1]] })).toBe(false);
    expect(large.validate({ value: 'a', recovery: 63 })).toBe(true);
    expect(large.validate({ value: 'a', recovery: 64 })).toBe(false);
    expect(large.validate({ value: 'a', recovery: { next: { next: { value: ['c'] } } } })).toBe(true);
    expect(large.validate({ value: 'a', recovery: { next: { next: { value: 1 } } } })).toBe(false);
  });

  it('preserves a valid authority union arm instead of projecting it into a narrower arm', () => {
    const epoch = { type: 'integer' as const, minimum: 1 };
    const authorityArms = [
      { type: 'object', properties: { connectionAuthorityEpoch: epoch },
        required: ['connectionAuthorityEpoch'], additionalProperties: false },
      { type: 'object', properties: { connectionAuthorityEpoch: epoch, bindingRevision: epoch, bindingAuthorityEpoch: epoch },
        required: ['connectionAuthorityEpoch', 'bindingRevision', 'bindingAuthorityEpoch'], additionalProperties: false },
    ];
    const schema = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ oneOf: authorityArms });
    const binding = { connectionAuthorityEpoch: 1, bindingRevision: 2, bindingAuthorityEpoch: 3 };
    expect(schema.parse(binding)).toEqual(binding);
    expect(createStoredReadSchema(schema).parse(binding)).toEqual(binding);
    expect(createStoredReadSchema(schema).parse({ connectionAuthorityEpoch: 1 })).toEqual({ connectionAuthorityEpoch: 1 });
    expect(createStoredReadSchema(schema).parse({ ...binding, retired: true })).toEqual(binding);
    expect(createStoredReadSchema(schema).safeParse({ ...binding, bindingRevision: 'invalid', retired: true }).success).toBe(false);
    const nested = createStoredReadSchema(protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ oneOf: authorityArms.map(authority => ({
      type: 'object', properties: { route: authority }, required: ['route'], additionalProperties: false,
    })) }));
    expect(nested.parse({ route: { ...binding, retired: true }, retired: true })).toEqual({ route: binding });
    expect(nested.safeParse({ route: { ...binding, bindingRevision: 'invalid', retired: true }, retired: true }).success).toBe(false);
    const ambiguous = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ oneOf: [
      { ...authorityArms[0], additionalProperties: true }, authorityArms[1],
    ] });
    expect(ambiguous.safeParse(binding).success).toBe(false);
    expect(createStoredReadSchema(ambiguous).safeParse(binding).success).toBe(false);
  });
  it('does not generate stored-read trial validators for arms contradicted by supplied property constants', async () => {
    const markers = ['storedConstTrialAlpha', 'storedConstTrialBeta', 'storedConstTrialGamma', 'storedConstTrialSelected'];
    const adapter = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ oneOf: markers.map(marker => ({
      type: 'object', properties: { recordKind: { const: marker }, [marker]: { type: 'string' } },
      required: ['recordKind', marker], additionalProperties: false,
    })) });
    const selected = markers[3]!;
    const value = { recordKind: selected, [selected]: 'retained', retired: true };
    expect(adapter.safeParse(value).success).toBe(false);
    const stored = createStoredReadSchema(adapter);

    // Observe V8's generated scripts after whole-root admission has finished.
    // No compiler, schema, Function constructor, or internal parser is replaced.
    const session = new Session();
    const scripts = new Set<string>();
    session.connect();
    session.on('Debugger.scriptParsed', ({ params }) => scripts.add(params.scriptId));
    try {
      await session.post('Debugger.enable');
      scripts.clear();
      expect(stored.parse(value)).toEqual({ recordKind: selected, [selected]: 'retained' });
      const compiledMarkers = new Set<string>();
      for (const scriptId of [...scripts]) {
        const { scriptSource } = await session.post('Debugger.getScriptSource', { scriptId });
        for (const marker of markers) {
          if (scriptSource.includes(marker)) compiledMarkers.add(marker);
        }
      }
      // The selected arm must still use the real compiler; a const match must
      // never become positive admission or erase its ordinary field checks.
      expect(compiledMarkers.has(selected)).toBe(true);
      expect([...compiledMarkers].filter(marker => marker !== selected)).toEqual([]);
      scripts.clear();
      const previouslyContradicted = markers[0]!;
      expect(stored.parse({ recordKind: previouslyContradicted, [previouslyContradicted]: 'later demand', retired: true }))
        .toEqual({ recordKind: previouslyContradicted, [previouslyContradicted]: 'later demand' });
      const laterSources = await Promise.all([...scripts].map(async scriptId => (
        await session.post('Debugger.getScriptSource', { scriptId })
      ).scriptSource));
      expect(laterSources.some(source => source.includes(previouslyContradicted))).toBe(true);
      expect(stored.safeParse({ recordKind: selected, [selected]: 7, retired: true }).success).toBe(false);
      expect(value).toEqual({ recordKind: selected, [selected]: 'retained', retired: true });
    } finally {
      session.disconnect();
    }
  });
  it('preserves missing constants, non-constant properties, and JSON-equivalent compound constants during stored union selection', () => {
    for (const tag of [false, 0, '', null, { first: 1, second: 2 }, ['one', 'two']]) {
      const adapter = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ oneOf: [
        { type: 'object', properties: { tag: { const: tag }, payload: { type: 'string' } },
          required: ['tag', 'payload'], additionalProperties: false },
        { type: 'object', properties: { tag: { const: { other: true } } },
          required: ['tag'], additionalProperties: false },
      ] });
      const suppliedTag = tag && !Array.isArray(tag) && typeof tag === 'object' ? { second: 2, first: 1 } : tag;
      expect(createStoredReadSchema(adapter).parse({ tag: suppliedTag, payload: 'kept', retired: true }))
        .toEqual({ tag: suppliedTag, payload: 'kept' });
      expect(createStoredReadSchema(adapter).safeParse({ tag: suppliedTag, payload: 7, retired: true }).success).toBe(false);
    }
    const optionalConstant = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ anyOf: [
      { type: 'object', properties: { optional: { const: 'present' }, payload: { type: 'string' } },
        required: ['payload'], additionalProperties: false },
      { type: 'string' },
    ] });
    expect(createStoredReadSchema(optionalConstant).parse({ payload: 'kept', retired: true })).toEqual({ payload: 'kept' });
  });
  it('refuses invalid known union fields when no arm survives a root object projection', () => {
    const arms = [
      { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false },
      { type: 'object', properties: { b: { type: 'string' } }, additionalProperties: false },
    ];
    const root = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ type: 'object', anyOf: arms });
    expect(createStoredReadSchema(root).safeParse({ a: 123, retired: true }).success).toBe(false);
    const shared = { shared: { type: 'string' } };
    const withShared = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ type: 'object', properties: shared,
      anyOf: arms.map(arm => ({ ...arm, properties: { ...shared, ...arm.properties } })),
    });
    const invalid = { shared: 'kept', a: 123, retired: true };
    expect(withShared.safeParse(invalid).success).toBe(false);
    expect(createStoredReadSchema(withShared).safeParse(invalid).success).toBe(false);
    expect(createStoredReadSchema(withShared).parse({ shared: 'kept', a: 'valid', retired: true }))
      .toEqual({ shared: 'kept', a: 'valid' });
  });
  it('reads nullable Launch Profile references through the canonical stored projection and retains profile normalization', () => {
    const schema = defineProtocolObject({
      profileId: LaunchProfileIdV2ProtocolSchema.nullable(),
    }, { policy: 'closed' });
    const stored = createProtocolStoredReadSchema(schema);

    expect(schema.safeParse({ profileId: 'worktree', retired: true }).success).toBe(false);
    expect(stored.parse({ profileId: '  worktree  ', retired: true })).toEqual({ profileId: 'worktree' });
    expect(stored.parse({ profileId: null, retired: true })).toEqual({ profileId: null });
    expect(stored.safeParse({ profileId: 7 }).success).toBe(false);
    expect(rehydrateCanonicalProtocolComposableSchema(schema.jsonSchema)?.safeParse({ profileId: null }).success).toBe(true);
  });
  it('runs the incumbent parser once per stored read when the stored projection has no object fields to drop', () => {
    let parses = 0;
    const schema = createProtocolComposableSchema<string, string>({ type: 'string', minLength: 1 }, (value) => {
      parses += 1;
      return typeof value === 'string' && value.length > 0
        ? { success: true, data: value.trim() }
        : { success: false, error: new ProtocolValidationError([{ path: [], code: 'custom', message: 'expected text' }]) };
    });
    const stored = createProtocolStoredReadSchema(schema);
    expect(stored.parse(' first ')).toBe('first');
    expect(stored.parse(' second ')).toBe('second');
    expect(stored.safeParse('').success).toBe(false);
    expect(parses).toBe(3);
  });
  it('walks each nested value once per stored read of a composed object', () => {
    let leafParses = 0;
    const leaf = createProtocolComposableSchema<string, string>({ type: 'string' }, (value) => {
      leafParses += 1;
      return typeof value === 'string'
        ? { success: true, data: value.trim() }
        : { success: false, error: new ProtocolValidationError([{ path: [], code: 'custom', message: 'expected text' }]) };
    });
    const inner = defineProtocolObject({ name: leaf }, { policy: 'additive-open/drop' });
    const middle = defineProtocolObject({ inner }, { policy: 'closed' });
    const outer = defineProtocolObject({ middle }, { policy: 'additive-open/drop' });
    const stored = createProtocolStoredReadSchema(outer);
    expect(stored.parse({ middle: { inner: { name: ' kept ', retired: 1 }, retired: 2 }, retired: 3 }))
      .toEqual({ middle: { inner: { name: 'kept' } } });
    expect(leafParses).toBe(1);
    expect(stored.safeParse({ middle: { inner: { name: 7 } } }).success).toBe(false);
    expect(stored.safeParse({ middle: {} }).success).toBe(false);
  });
  it('admits primitive and array native roots while projecting only stored object extras', () => {
    const scalar = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ type: 'string', enum: ['linux', 'darwin'] });
    expect(scalar.parse('linux')).toBe('linux');
    expect(scalar.safeParse('win32').success).toBe(false);
    expect(createStoredReadSchema(scalar).parse('darwin')).toBe('darwin');
    const array = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({ type: 'array', items: {
      type: 'object', properties: { image: { type: 'string' } }, required: ['image'], additionalProperties: false,
    } });
    const value = [{ image: 'linux', futureNativeFact: true }];
    expect(array.safeParse(value).success).toBe(false);
    expect(createStoredReadSchema(array).parse(value)).toEqual([{ image: 'linux' }]);
    expect(createStoredReadSchema(array).safeParse([{ image: 7 }]).success).toBe(false);
    expect(value[0]?.futureNativeFact).toBe(true);
    expect(zodSchemaToJsonSchemaObject(array).type).toBe('array');
  });
  it('drops stored native extras without weakening strict declared ingress or union identity', () => {
    const schema = createPluginJsonSchemaZodObjectAdapter({ type: 'object', properties: {
      native: { oneOf: [
        { type: 'object', properties: { kind: { const: 'a' }, id: { type: 'string' } }, required: ['kind', 'id'], additionalProperties: false },
        { type: 'object', properties: { kind: { const: 'b' }, name: { type: 'string' } }, required: ['kind', 'name'], additionalProperties: false },
      ] },
    }, required: ['native'], additionalProperties: false });
    const value = { native: { kind: 'b', name: 'retained', extra: true }, extra: true };
    expect(schema.safeParse(value).success).toBe(false);
    expect(createStoredReadSchema(schema).parse(value)).toEqual({ native: { kind: 'b', name: 'retained' } });
    expect(value.native.extra).toBe(true);
    expect(createStoredReadSchema(schema).safeParse({ native: { kind: 'b', name: 3, extra: true } }).success).toBe(false);
  });
  it('validates the real trigger-removal output against its frozen recursive Action projection', () => {
    const outputSchema = WorkflowActionOutputSchemasV1['workflow.trigger.remove'];
    const result = outputSchema.parse({ set: {
      automationId: 'origin-automation', revision: 1, enabled: false, health: 'available', triggers: [],
    } });
    if (!('set' in result)) throw new Error('Expected the retained trigger set');
    const projected = zodSchemaToJsonSchemaObject(outputSchema, { target: 'draft-7' });
    expect(JSON.stringify(projected)).toContain('"$ref"');
    const frozen = normalizePluginJsonSchema(JSON.parse(JSON.stringify(projected)));
    expect(validateExecutionRunProfileResult(result, { kind: 'json', schema: frozen }))
      .toEqual({ ok: true, value: result });
    expect(validateExecutionRunProfileResult({ set: { ...result.set, health: 'invalid' } }, { kind: 'json', schema: frozen }))
      .toMatchObject({ ok: false, reason: 'schema_mismatch' });
  });

  it.each(['definitions', '$defs'])('validates recursive local %s and escaped JSON Pointer names', (keyword) => {
    const schema = { [keyword]: { 'node/name~': {
      type: 'object', properties: { value: { type: 'string' }, children: {
        type: 'array', items: { $ref: `#/${keyword}/node~1name~0` },
      } }, required: ['value', 'children'], additionalProperties: false,
    } }, $ref: `#/${keyword}/node~1name~0` };
    const validate = compilePluginJsonSchema(schema);
    expect(validate({ value: 'root', children: [{ value: 'child', children: [] }] })).toBe(true);
    expect(validate({ value: 'root', children: [{ value: 1, children: [] }] })).toBe(false);
    expect(validate({ value: 'root', children: [], extra: true })).toBe(false);
  });

  it('keeps document-local references rooted in the admitted schema during stored union selection', () => {
    // Like Channels' embedded configured-Fix arm: a union member refers to a
    // sibling's schema by its document pointer, outside definitions/$defs.
    const schema = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({
      type: 'object', properties: { kind: { type: 'string' }, payload: {} },
      required: ['kind', 'payload'], additionalProperties: false,
      oneOf: [
        { properties: { kind: { const: 'original' }, payload: {
          type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false,
        } } },
        { properties: { kind: { const: 'referenced' }, payload: { $ref: '#/oneOf/0/properties/payload' } } },
      ],
    });
    const stored = createStoredReadSchema(schema);
    for (const kind of ['original', 'referenced']) {
      const value = { kind, payload: { text: 'retained' } };
      expect(schema.safeParse(value).success).toBe(true);
      expect(stored.parse(value)).toEqual(value);
      expect(stored.parse({ ...value, payload: { ...value.payload, retired: true }, retired: true })).toEqual(value);
      expect(stored.safeParse({ kind, payload: { text: 7 }, retired: true }).success).toBe(false);
    }
  });

  it.each([
    ['device config', '#/definitions/device%20config'],
    ['a/b', '#/definitions/a~1b'],
    ['a~b', '#/definitions/a%7E0b'],
    ['50%', '#/definitions/50%25'],
  ])('reads a stored row through the definition %s it was written with', (name, $ref) => {
    const schema = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({
      type: 'object', properties: { id: { type: 'string' }, value: { $ref } }, required: ['id', 'value'],
      additionalProperties: false,
      definitions: { [name]: { type: 'object', properties: { label: { type: 'string' } }, required: ['label'], additionalProperties: false } },
    });
    const row = { id: 'one', value: { label: 'kept' } };
    expect(schema.safeParse(row).success).toBe(true);
    const stored = createStoredReadSchema(schema);
    expect(stored.parse(row)).toEqual(row);
    expect(stored.parse({ ...row, value: { ...row.value, retired: true } })).toEqual(row);
    expect(stored.safeParse({ ...row, value: { label: 1 } }).success).toBe(false);
  });

  it('compiles self-contained stored union arms without the whole root document', () => {
    // Channels' channel-state contract is a 545 KB document read through
    // hundreds of union arms; each trial must not re-process the full root.
    const filler = Object.fromEntries(Array.from({ length: 64 }, (_unused, index) => [
      `storedRootFiller${index}`, { type: 'string', description: 'root-only filler' },
    ]));
    const arms = ['alpha', 'beta', 'gamma'].map(kind => ({
      type: 'object' as const, properties: { kind: { const: kind }, [kind]: { anyOf: [{ const: 'kept' }, { const: 'other' }] } },
      required: ['kind', kind], additionalProperties: false as const,
    }));
    const adapter = protocolComposableKernel.createPluginJsonSchemaZodValueAdapter({
      type: 'object', properties: { record: { oneOf: arms }, ...filler }, required: ['record'], additionalProperties: false,
    });
    const stored = createStoredReadSchema(adapter);
    // Ajv is the third-party compiler boundary; the spy calls through.
    const compile = vi.spyOn(Ajv.prototype, 'compile');
    try {
      expect(stored.parse({ record: { kind: 'gamma', gamma: 'kept', retired: true } }))
        .toEqual({ record: { kind: 'gamma', gamma: 'kept' } });
      expect(stored.safeParse({ record: { kind: 'gamma', gamma: 'missing', retired: true } }).success).toBe(false);
      const trials = compile.mock.calls.map(([schema]) => JSON.stringify(schema));
      expect(trials.length).toBeGreaterThan(0);
      expect(trials.filter(schema => schema.includes('storedRootFiller')).length).toBe(0);
    } finally {
      compile.mockRestore();
    }
  });

  it('validates root recursion without dereferencing the schema into a cyclic JSON value', () => {
    const validate = compilePluginJsonSchema({ type: 'object', properties: {
      child: { $ref: '#' }, value: { type: 'string' },
    }, required: ['value'], additionalProperties: false });
    expect(validate({ value: 'root', child: { value: 'child' } })).toBe(true);
    expect(validate({ value: 'root', child: { value: 1 } })).toBe(false);
  });

  it.each(['https://example.test/schema.json#/node', 'file:///schema.json', 'other.json#/node', '#anchor'])
  ('refuses non-document-local JSON Pointer references (%s), even in unused definitions', ($ref) => {
    expect(() => normalizePluginJsonSchema({ definitions: { unused: { $ref } }, type: 'string' })).toThrow();
    expect(() => compilePluginJsonSchema({ $ref })).toThrow();
  });

  it('refuses unresolved local references and malformed definition schemas', () => {
    expect(() => compilePluginJsonSchema({ $ref: '#/definitions/missing' })).toThrow();
    expect(() => compilePluginJsonSchema({ definitions: { unused: { anyOf: [] } }, type: 'string' })).toThrow();
  });

  it('enforces negation projected by forbidden Action fields, including local references', () => {
    const validate = compilePluginJsonSchema({ definitions: { denied: { const: 'denied' } },
      type: 'object', properties: { value: { type: 'string', not: { $ref: '#/definitions/denied' } },
        forbidden: { not: {} } }, required: ['value'], additionalProperties: false });
    expect(validate({ value: 'allowed' })).toBe(true);
    expect(validate({ value: 'denied' })).toBe(false);
    expect(validate({ value: 'allowed', forbidden: null })).toBe(false);
    expect(() => normalizePluginJsonSchema({ not: { anyOf: [] } })).toThrow();
  });

  it('validates Action-projected exclusive numeric boundaries without weakening them', () => {
    const validate = compilePluginJsonSchema({ type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 2 });
    expect([0, 1, 2].map((value) => validate(value))).toEqual([false, true, false]);
  });
  it('preserves native whole-second duration constraints through warm, cold and compiled admission', () => {
    const options = { integer: true, minimum: 1000, maximum: 86400000, multipleOf: 1000 };
    const duration = defineProtocolNumber(options);
    expect(duration.safeParse(1001).success).toBe(false);
    const cold = rehydrateCanonicalProtocolComposableSchema(duration.jsonSchema);
    const compiled = compilePluginJsonSchema(duration.jsonSchema);
    for (const value of [1000, 86400000]) {
      expect(duration.parse(value)).toBe(value);
      expect(cold?.parse(value)).toBe(value);
      expect(compiled(value)).toBe(true);
    }
    expect(cold?.safeParse(1001).success).toBe(false);
    expect(compiled(1001)).toBe(false);
  });
  it('validates Action-projected record key constraints without permitting another key', () => {
    const validate = compilePluginJsonSchema({ type: 'object', propertyNames: { enum: ['one'] }, additionalProperties: { type: 'string' } });
    expect(validate({ one: 'valid' })).toBe(true);
    expect(validate({ two: 'invalid' })).toBe(false);
  });
  it('keeps ordinary regex authoring non-normalizing across warm, cold, and AJV admission', () => {
    const ordinary = defineProtocolString({ pattern: '^\\s*\\S\\s*$' });
    const coldOrdinary = rehydrateCanonicalProtocolComposableSchema(ordinary.jsonSchema);
    const validateOrdinary = compilePluginJsonSchema(ordinary.jsonSchema);

    expect(ordinary.parse(' a ')).toBe(' a ');
    expect(coldOrdinary?.parse(' a ')).toBe(' a ');
    expect(validateOrdinary(' a ')).toBe(true);
  });

  it('rejects retired trim/code-unit schema keywords', () => {
    for (const schema of [
      { type: 'string', 'x-happier-trim': { type: 'string' } },
      { type: 'string', 'x-happier-max-code-units': 4 },
    ]) {
      expect(() => compilePluginJsonSchema(schema)).toThrow();
      expect(rehydrateCanonicalProtocolComposableSchema(schema)).toBeNull();
    }
  });

  it('enforces Protocol-owned byte ceilings at the canonical compiler boundary', () => {
    const validate = compilePluginJsonSchema({
      type: 'object',
      properties: {
        text: { type: 'string', 'x-happier-max-utf8-bytes': 4 },
        value: { 'x-happier-max-serialized-utf8-bytes': 6 },
      },
      required: ['text', 'value'],
      additionalProperties: false,
    });

    expect(validate({ text: 'éé', value: 'éé' })).toBe(true);
    expect(validate({ text: 'ééé', value: 'éé' })).toBe(false);
    expect(validate({ text: 'éé', value: 'ééé' })).toBe(false);
    expect(() => compilePluginJsonSchema({
      type: 'string',
      'x-happier-max-utf8-bytes': 0,
    })).toThrow(/x-happier-max-utf8-bytes/u);
    expect(() => compilePluginJsonSchema({
      type: 'string',
      'x-happier-unbounded-bytes': 4,
    })).toThrow(/x-happier-unbounded-bytes/u);
  });

  it('keeps generic schema collection size independent from the tighter UI JSON collection boundary', () => {
    const schema = {
      enum: Array.from({ length: 8_193 }, (_, index) => index),
    };

    expect(() => compilePluginJsonSchema(schema)).not.toThrow();
  });

  it('validates nested null-prototype enum and const values with JSON semantics', () => {
    const validate = compilePluginJsonSchema({
      allOf: [
        { enum: [{ valueOf: 'literal', nested: [{ enabled: true }], amount: 4 }] },
        { const: { amount: 4, nested: [{ enabled: true }], valueOf: 'literal' } },
      ],
    });
    const value = Object.assign(Object.create(null) as Record<string, unknown>, {
      amount: 4,
      nested: [Object.assign(Object.create(null) as Record<string, unknown>, { enabled: true })],
      valueOf: 'literal',
    });

    expect(isValidPluginJsonSchemaValue(validate, value)).toBe(true);
  });

  it('enforces uniqueItems with the same canonical JSON equality used by enum and const', () => {
    const validate = compilePluginJsonSchema({
      type: 'array',
      uniqueItems: true,
    });
    const unique = [
      Object.assign(Object.create(null) as Record<string, unknown>, {
        principal: 'principal-a',
        grants: ['read'],
      }),
      { principal: 'principal-b', grants: ['read'] },
    ];
    const duplicate = [
      Object.assign(Object.create(null) as Record<string, unknown>, {
        principal: 'principal-a',
        grants: ['read'],
      }),
      { grants: ['read'], principal: 'principal-a' },
    ];

    expect(validate(unique)).toBe(true);
    expect(validate(duplicate)).toBe(false);
    expect(isValidPluginJsonSchemaValue(validate, unique)).toBe(true);
    expect(isValidPluginJsonSchemaValue(validate, duplicate)).toBe(false);
  });

  it('rejects accessor-backed values and schemas without invoking accessors', () => {
    const validate = compilePluginJsonSchema({ const: { valueOf: 'literal', enabled: true } });
    let reads = 0;
    const value = { enabled: true } as Record<string, unknown>;
    Object.defineProperty(value, 'valueOf', {
      enumerable: true,
      get() {
        reads += 1;
        throw new Error('accessor must not execute');
      },
    });

    expect(isValidPluginJsonSchemaValue(validate, value)).toBe(false);

    const variants: unknown[] = [];
    Object.defineProperty(variants, '0', {
      enumerable: true,
      get() {
        reads += 1;
        throw new Error('schema accessor must not execute');
      },
    });
    variants.length = 1;
    expect(() => compilePluginJsonSchema({ anyOf: variants })).toThrow();
    expect(reads).toBe(0);
  });

  it('rejects duplicate enum values, malformed schemas, and non-JSON instance values', () => {
    expect(() => compilePluginJsonSchema({
      enum: [{ first: 1, second: 2 }, { second: 2, first: 1 }],
    })).toThrow(/enum values must be unique/i);
    expect(() => compilePluginJsonSchema({ enum: [-0, 0] })).toThrow(/enum values must be unique/i);
    expect(() => compilePluginJsonSchema({ anyOf: [] })).toThrow();
    expect(() => compilePluginJsonSchema({ type: 'string', format: 'unsupported-format' })).toThrow(/format/u);

    const cyclicSchema: Record<string, unknown> = { type: 'object' };
    cyclicSchema.properties = { self: cyclicSchema };
    expect(() => compilePluginJsonSchema(cyclicSchema)).toThrow();

    const objectValidator = compilePluginJsonSchema({ type: 'object' });
    const cyclicValue: Record<string, unknown> = {};
    cyclicValue.self = cyclicValue;
    expect(isValidPluginJsonSchemaValue(objectValidator, cyclicValue)).toBe(false);
    expect(isValidPluginJsonSchemaValue(objectValidator, Object.create({ inherited: true }))).toBe(false);
  });

  it('preserves padded native byte validation across executable, portable and rehydrated strings', () => {
    for (const schema of [defineProtocolString({ format: 'byte' }), defineProtocolUtf8String({ format: 'byte', maxUtf8Bytes: 8 })]) {
      const portable = compilePluginJsonSchema(schema.jsonSchema);
      const rehydrated = rehydrateCanonicalProtocolComposableSchema(schema.jsonSchema);
      expect(rehydrated).not.toBeNull();
      for (const valid of ['', 'AQID', 'AA==', 'AAA=', 'AB==']) {
        expect(schema.safeParse(valid).success).toBe(true);
        expect(portable(valid)).toBe(true);
        expect(rehydrated?.safeParse(valid).success).toBe(true);
      }
      for (const invalid of ['A', 'AAA', 'A===', 'AA=A', 'AA==\n', ' AA==', 'AA-_']) {
        expect(schema.safeParse(invalid).success).toBe(false);
        expect(portable(invalid)).toBe(false);
        expect(rehydrated?.safeParse(invalid).success).toBe(false);
      }
    }
  });

  it('normalizes the supported draft marker and validates the common format vocabulary', () => {
    expect(normalizePluginJsonSchema({
      $schema: 'https://json-schema.org/draft-07/schema',
      type: 'string',
      format: 'email',
    })).toEqual({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'string',
      format: 'email',
    });

    const validateEmail = compilePluginJsonSchema({ type: 'string', format: 'email' });
    expect(validateEmail('author@example.com')).toBe(true);
    expect(validateEmail('not-an-email')).toBe(false);
    expect(() => normalizePluginJsonSchema({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'string',
    })).toThrow(/\$schema/u);
  });

  it('takes one recursively frozen schema snapshot for each admitted compiler boundary', () => {
    const source = {
      $schema: 'https://json-schema.org/draft-07/schema',
      type: 'object' as const,
      properties: {
        items: {
          type: 'array' as const,
          items: { type: 'string' as const, minLength: 2 },
        },
      },
      required: ['items'],
      additionalProperties: false,
    };

    const prepared = preparePluginJsonSchema(source);
    const normalized = prepared.jsonSchema;
    const separatelyNormalized = normalizePluginJsonSchema(source);

    expect(prepared.jsonSchema).toBe(normalized);
    expect(separatelyNormalized).toBe(normalized);
    expect(separatelyNormalized).toEqual(normalized);
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(Object.isFrozen(normalized.properties)).toBe(true);
    expect(Object.isFrozen(normalized.properties.items)).toBe(true);
    expect(Object.isFrozen(normalized.properties.items.items)).toBe(true);
    expect(Object.isFrozen(normalized.required)).toBe(true);
    expect(Object.isFrozen(source)).toBe(false);

    source.properties.items.items.minLength = 1;
    expect(normalized.properties.items.items.minLength).toBe(2);
    expect(Reflect.set(normalized.properties.items.items, 'minLength', 1)).toBe(false);
    expect(prepared.validate({ items: ['ok'] })).toBe(true);
    expect(prepared.validate({ items: ['x'] })).toBe(false);
    const changed = preparePluginJsonSchema(source);
    expect(changed.validate).not.toBe(prepared.validate);
    expect(changed.validate({ items: ['x'] })).toBe(true);
    let accessorReads = 0;
    Object.defineProperty(source.properties.items.items, 'minLength', {
      enumerable: true,
      get() { accessorReads += 1; return 1; },
    });
    expect(() => preparePluginJsonSchema(source)).toThrow();
    expect(accessorReads).toBe(0);
  });
});

describe('plugin JSON Schema Zod object adapter', () => {
  it('presents an omitted plugin schema as the MCP empty object contract', () => {
    const adapter = createPluginJsonSchemaZodObjectAdapter({});

    expect(adapter.safeParse({}).success).toBe(true);
    expect(z.toJSONSchema(adapter, { target: 'draft-7' })).toMatchObject({
      type: 'object',
    });
  });

  it('preserves the bounded schema for presentation while delegating validation to the canonical compiler', () => {
    const schema = {
      type: 'object' as const,
      properties: {
        selector: {
          const: {
            kind: 'workspace',
            paths: ['src', 'tests'],
          },
        },
      },
      required: ['selector'],
      additionalProperties: false,
    };

    const adapter = createPluginJsonSchemaZodObjectAdapter(schema);

    expect(adapter.safeParse({
      selector: {
        paths: ['src', 'tests'],
        kind: 'workspace',
      },
    }).success).toBe(true);
    expect(adapter.safeParse({
      selector: {
        kind: 'workspace',
        paths: ['src'],
      },
    }).success).toBe(false);
    expect(z.toJSONSchema(adapter, { target: 'draft-7' })).toMatchObject(schema);
  });
});

describe('protocol composable schema kernel', () => {
  it('composes admitted child documents without repeating schema admission', () => {
    const child = defineProtocolObject({ kind: defineProtocolLiteral('entry') }, { policy: 'closed' });
    // Call-through instrumentation: the real schema validator and all internal
    // parsing stay active. Count declaration admissions, never elapsed time.
    const admissions = vi.spyOn(PluginJsonSchemaV2Schema, 'safeParse');
    try {
      const schemas = Array.from({ length: 100 }, () => defineProtocolObject({
        entry: child.optional().nullable(),
        entries: defineProtocolUniqueArray(child),
      }, { policy: 'closed' }));
      const constructionAdmissions = admissions.mock.calls.length;
      expect(schemas[0]!.parse({ entry: null, entries: [{ kind: 'entry' }] }))
        .toEqual({ entry: null, entries: [{ kind: 'entry' }] });
      expect(schemas[0]!.safeParse({ entries: [{ kind: 'entry', extra: true }] }).success).toBe(false);
      expect(schemas[0]!.safeParse({ entries: [{ kind: 'entry' }], extra: true }).success).toBe(false);
      console.info('protocol-composition-admissions', { definitions: schemas.length, constructionAdmissions,
        afterFirstUseAdmissions: admissions.mock.calls.length });
      expect(constructionAdmissions).toBe(0);
      expect(admissions.mock.calls.length).toBe(0);
    } finally { admissions.mockRestore(); }
  });

  it('keeps the public Protocol barrel importable without treating composables as Zod schemas', () => {
    expect(ProtocolPublic.PluginIdSchema.safeParse('happier.test').success).toBe(true);
    expect(Reflect.ownKeys(ProtocolPublic.PluginIdSchema).sort()).toEqual([
      'jsonSchema',
      'nullable',
      'optional',
      'parse',
      'safeParse',
    ]);
  });

  it('exposes each canonical constructor result as exactly the neutral five-member plain object', () => {
    const schema = defineProtocolObject({
      kind: defineProtocolLiteral('identity'),
    }, { policy: 'closed' });

    const assertNeutralSurface = (value: object) => {
      expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
      expect(Reflect.ownKeys(value).sort()).toEqual([
        'jsonSchema',
        'nullable',
        'optional',
        'parse',
        'safeParse',
      ]);
      expect(value).not.toHaveProperty('_zod');
      expect(value).not.toHaveProperty('refine');
      expect(value).not.toHaveProperty('transform');
      expect(value).not.toHaveProperty('parseAsync');
    };

    assertNeutralSurface(schema);
    assertNeutralSurface(schema.optional());
    assertNeutralSurface(schema.nullable());
  });

  it('admits a composable member only on its complete five-member surface', () => {
    const complete = defineProtocolString({ minLength: 1 });
    expect(defineProtocolObject({ label: complete }, { policy: 'closed' }).jsonSchema)
      .toMatchObject({ properties: { label: { type: 'string' } } });

    // A plain JSON Schema is manifest data, never an executable member.
    expect(() => defineProtocolObject(
      { label: { type: 'string' } } as unknown as Readonly<
        Record<string, ProtocolComposableSchema<unknown, unknown>>
      >,
      { policy: 'closed' },
    )).toThrow(TypeError);

    // Each member is load-bearing: dropping exactly one from an otherwise
    // complete composable must not be accepted as a second schema spelling.
    for (const omitted of ['jsonSchema', 'parse', 'safeParse', 'optional', 'nullable'] as const) {
      const partial: Record<string, unknown> = { ...complete };
      // `parse`/`safeParse`/`optional`/`nullable` are own enumerable members of
      // the neutral plain object, so a spread copy carries all five.
      expect(Object.hasOwn(partial, omitted)).toBe(true);
      delete partial[omitted];
      expect(() => defineProtocolObject(
        { label: partial } as unknown as Readonly<
          Record<string, ProtocolComposableSchema<unknown, unknown>>
        >,
        { policy: 'closed' },
      )).toThrow(TypeError);
    }
  });

  it('composes a mutable structural schema across copies without an identity gate', () => {
    // Caller-authored documents still cross full vocabulary/semantic admission,
    // including unused descendants, before an executable parser is published.
    expect(() => createProtocolComposableSchema({
      type: 'string', definitions: { unused: { anyOf: [] } },
    }, value => ({ success: true, data: value }))).toThrow();
    const copy = <TInput, TOutput>(
      source: ProtocolComposableSchema<TInput, TOutput>,
    ): ProtocolComposableSchema<TInput, TOutput> => ({
      jsonSchema: structuredClone(source.jsonSchema),
      parse(value: unknown): TOutput {
        return source.parse(value);
      },
      safeParse(value: unknown) {
        return source.safeParse(value);
      },
      optional() {
        return copy(source.optional());
      },
      nullable() {
        return copy(source.nullable());
      },
    });
    const copiedString = copy(defineProtocolString({ minLength: 2 }));
    const schema = defineProtocolObject({
      optionalLabel: copiedString.optional(),
      nullableLabel: copiedString.nullable(),
    }, { policy: 'closed' });
    const validates = compilePluginJsonSchema(schema.jsonSchema);

    expect(Object.isFrozen(copiedString)).toBe(false);
    expect(Object.isFrozen(copiedString.jsonSchema)).toBe(false);
    expect(Object.getOwnPropertySymbols(copiedString)).toEqual([]);
    for (const value of [
      { nullableLabel: null },
      { optionalLabel: 'ok', nullableLabel: 'also ok' },
    ]) {
      expect(schema.safeParse(value).success).toBe(true);
      expect(isValidPluginJsonSchemaValue(validates, value)).toBe(true);
    }
    for (const value of [
      { nullableLabel: undefined },
      { optionalLabel: 'x', nullableLabel: null },
      { nullableLabel: 1 },
    ]) {
      expect(schema.safeParse(value).success).toBe(false);
      expect(isValidPluginJsonSchemaValue(validates, value)).toBe(false);
    }
  });

  it('rehydrates optional object fields without making the enclosing schema optional', () => {
    const authored = defineProtocolObject({
      requiredLabel: defineProtocolString({ minLength: 1 }),
      optionalLabel: defineProtocolString({ minLength: 1 }).optional(),
    }, { policy: 'closed' });
    const rehydrated = rehydrateCanonicalProtocolComposableSchema(authored.jsonSchema);

    expect(rehydrated).not.toBeNull();
    if (rehydrated === null) throw new Error('Expected the canonical object schema to rehydrate');
    expectTypeOf(rehydrated).toEqualTypeOf<
      ProtocolComposableSchema<ProtocolJsonValue, ProtocolJsonValue>
    >();
    expect(rehydrated.safeParse({ requiredLabel: 'ready' })).toEqual({
      success: true,
      data: { requiredLabel: 'ready' },
    });
    expect(rehydrated.safeParse({}).success).toBe(false);
    expect(rehydrated.safeParse(undefined).success).toBe(false);
  });

  it('retains serialized input-byte bounds on nested structural unions after rehydration', () => {
    const member = defineProtocolObject({
      kind: defineProtocolLiteral('open'),
      label: defineProtocolString(),
    }, { policy: 'closed' });
    const accepted = { kind: 'open', label: 'éé' };
    const maximum = new TextEncoder().encode(JSON.stringify(accepted)).byteLength;
    const bounded = defineProtocolUnion([
      member,
      defineProtocolLiteral(null),
    ], { maxSerializedUtf8Bytes: maximum });
    const authored = defineProtocolObject({ command: bounded.nullable().optional() }, { policy: 'closed' });
    const cold = rehydrateCanonicalProtocolComposableSchema(authored.jsonSchema);
    const validates = compilePluginJsonSchema(authored.jsonSchema);
    expect(cold).not.toBeNull();

    for (const value of [{ command: accepted }, { command: null }, {}]) {
      expect(authored.parse(value)).toEqual(value);
      expect(cold?.parse(value)).toEqual(value);
      expect(isValidPluginJsonSchemaValue(validates, value)).toBe(true);
    }
    for (const value of [
      { command: { kind: 'open', label: 'ééé' } },
      { command: {} },
      { command: { kind: 'unknown', label: '' } },
      { command: { ...accepted, extra: true } },
    ]) {
      expect(authored.safeParse(value).success).toBe(false);
      expect(cold?.safeParse(value).success).toBe(false);
      expect(isValidPluginJsonSchemaValue(validates, value)).toBe(false);
    }

    const dropsUnknown = defineProtocolUnion([
      defineProtocolObject({ kind: defineProtocolLiteral('open') }, { policy: 'additive-open/drop' }),
      defineProtocolLiteral(false),
    ], { maxSerializedUtf8Bytes: maximum });
    const largeInput = { kind: 'open', extra: 'x'.repeat(maximum) };
    expect(dropsUnknown.safeParse(largeInput).success).toBe(false);
    expect(rehydrateCanonicalProtocolComposableSchema(dropsUnknown.jsonSchema)?.safeParse(largeInput).success)
      .toBe(false);
    expect(isValidPluginJsonSchemaValue(compilePluginJsonSchema(dropsUnknown.jsonSchema), largeInput)).toBe(false);
  });

  it('preserves optional literals and ordered overlapping union normalization', () => {
    const optional = defineProtocolUnion([
      defineProtocolObject({ kind: defineProtocolLiteral('optional').optional(), value: defineProtocolString() }, { policy: 'closed' }),
      defineProtocolLiteral(null),
    ]);
    expect(optional.parse({ value: 'without discriminator' })).toEqual({ value: 'without discriminator' });
    expect(optional.safeParse({ kind: 'other', value: 'wrong discriminator' }).success).toBe(false);
    const overlapping = defineProtocolUnion([
      defineProtocolObject({ kind: defineProtocolLiteral('same'), count: defineProtocolNumber() }, { policy: 'closed' }),
      defineProtocolObject({ kind: defineProtocolLiteral('same') }, { policy: 'additive-open/drop' }),
      defineProtocolObject({ kind: defineProtocolLiteral('same') }, { policy: 'additive-open/preserve' }),
    ]);
    expect(overlapping.parse({ kind: 'same', count: 3 })).toEqual({ kind: 'same', count: 3 });
    expect(overlapping.parse({ kind: 'same', count: 'invalid first arm', extra: true })).toEqual({ kind: 'same' });
    const literals = defineProtocolUnion([defineProtocolLiteral(false), defineProtocolLiteral(0), defineProtocolLiteral('0')]);
    for (const value of [false, 0, '0']) expect(literals.parse(value)).toBe(value);
    expect(literals.safeParse(true).success).toBe(false);
  });

  it('does not infer custom parser admission from its projected literal', () => {
    const normalizing = createProtocolComposableSchema<string, 'canonical'>(
      { const: 'canonical' }, () => ({ success: true, data: 'canonical' }),
    );
    const scalar = defineProtocolUnion([normalizing, defineProtocolLiteral(null)]);
    expect(scalar.parse('legacy')).toBe('canonical');
    expect(defineProtocolUnion([normalizing, defineProtocolLiteral('legacy')]).parse('legacy')).toBe('canonical');
    const object = defineProtocolUnion([
      defineProtocolObject({ kind: normalizing }, { policy: 'closed' }),
      defineProtocolLiteral(null),
    ]);
    expect(object.parse({ kind: 'legacy' })).toEqual({ kind: 'canonical' });
  });

  it('captures number and object policy options before callers mutate them', () => {
    const numberOptions = { integer: true };
    const objectOptions: { policy: 'closed' | 'additive-open/preserve' } = { policy: 'closed' };
    const authored = defineProtocolObject({ count: defineProtocolNumber(numberOptions) }, objectOptions);
    const cold = rehydrateCanonicalProtocolComposableSchema(authored.jsonSchema);
    const validates = compilePluginJsonSchema(authored.jsonSchema);
    numberOptions.integer = false;
    objectOptions.policy = 'additive-open/preserve';

    expect(authored.parse({ count: 1 })).toEqual({ count: 1 });
    for (const value of [{ count: 1.5 }, { count: 1, extra: true }]) {
      expect.soft(authored.safeParse(value).success, JSON.stringify(value)).toBe(false);
      expect(cold?.safeParse(value).success).toBe(false);
      expect(isValidPluginJsonSchemaValue(validates, value)).toBe(false);
    }
  });

  it('rehydrates canonical object schemas after manifest key ordering', () => {
    const authored = defineProtocolObject({
      zeta: defineProtocolString({ minLength: 1 }),
      alpha: defineProtocolString({ minLength: 1 }).optional(),
      beta: defineProtocolObject({
        zetaNested: defineProtocolString({ minLength: 1 }),
        alphaNested: defineProtocolString({ minLength: 1 }).optional(),
        betaNested: defineProtocolString({ minLength: 1 }),
      }, { policy: 'closed' }),
    }, { policy: 'closed' });
    const reordered = deepSortObjectKeys(authored.jsonSchema);
    if (typeof reordered !== 'object' || reordered === null || Array.isArray(reordered)) {
      throw new Error('Canonical schema projection must remain an object');
    }

    const rehydrated = rehydrateCanonicalProtocolComposableSchema(reordered);

    expect(rehydrated?.safeParse({
      zeta: 'z',
      beta: { zetaNested: 'nested-z', betaNested: 'nested-b' },
    })).toEqual({
      success: true,
      data: {
        zeta: 'z',
        beta: { zetaNested: 'nested-z', betaNested: 'nested-b' },
      },
    });
    expect(rehydrated?.safeParse({ zeta: 'z' }).success).toBe(false);
  });

  it('rehydrates exact nested unknown-key policies and declines merely valid JSON Schema', () => {
    const authored = defineProtocolObject({
      drop: defineProtocolObject({ label: defineProtocolString() }, { policy: 'additive-open/drop' }),
      preserve: defineProtocolObject({ label: defineProtocolString() }, { policy: 'additive-open/preserve' }),
      typed: defineProtocolObject({ label: defineProtocolString() }, {
        policy: 'additive-open/preserve',
        additionalProperties: defineProtocolString({ minLength: 1 }),
      }),
      optionalNullable: defineProtocolString({ minLength: 1 }).nullable().optional(),
      orderedUnion: defineProtocolUnion([
        defineProtocolObject({ kind: defineProtocolLiteral('same') }, { policy: 'additive-open/drop' }),
        defineProtocolObject({ kind: defineProtocolLiteral('same') }, { policy: 'additive-open/preserve' }),
      ]),
    }, { policy: 'closed' });
    const rehydrated = rehydrateCanonicalProtocolComposableSchema(authored.jsonSchema);

    const accepted = {
      drop: { label: 'drop', future: 'discarded' },
      preserve: { label: 'preserve', future: 'retained' },
      typed: { label: 'typed', future: 'also-retained' },
      optionalNullable: null,
      orderedUnion: { kind: 'same', future: 'first-arm-drops' },
    };
    expect(rehydrated?.safeParse(accepted)).toEqual({
      success: true,
      data: {
        drop: { label: 'drop' },
        preserve: { label: 'preserve', future: 'retained' },
        typed: { label: 'typed', future: 'also-retained' },
        optionalNullable: null,
        orderedUnion: { kind: 'same' },
      },
    });
    for (const value of [
      accepted,
      { ...accepted, optionalNullable: undefined },
      { ...accepted, optionalNullable: 'present' },
      { ...accepted, typed: { label: 'typed', future: 42 } },
      { ...accepted, rootUnknown: 'closed' },
    ]) {
      expect(rehydrated?.safeParse(value)).toEqual(authored.safeParse(value));
    }
    expect(rehydrated?.safeParse({ ...accepted, typed: { label: 'typed', future: 42 } }).success)
      .toBe(false);
    expect(rehydrated?.safeParse({ ...accepted, rootUnknown: 'closed' }).success).toBe(false);
    // The emitted DSL omits an empty required list. A hand-authored schema
    // remains valid JSON Schema but is not an exact canonical projection.
    expect(rehydrateCanonicalProtocolComposableSchema({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    })).toBeNull();
  });

  it('enforces unique-array equality after Protocol child normalization', () => {
    const schema = defineProtocolUniqueArray(defineProtocolObject({
      kind: defineProtocolString(),
    }, { policy: 'additive-open/drop' }));
    const validates = compilePluginJsonSchema(schema.jsonSchema);
    const distinctBeforeNormalization = [
      { kind: 'ready', localOnly: 'first' },
      { kind: 'ready', localOnly: 'second' },
    ];
    const uniqueAfterNormalization = [
      { kind: 'ready', localOnly: 'first' },
      { kind: 'ready-other', localOnly: 'second' },
    ];

    // The emitted JSON Schema can see only the pre-normalized input. The
    // executable Protocol parser is the canonical owner of child normalization,
    // and therefore rejects items that collide after open/drop normalization.
    expect(validates(distinctBeforeNormalization)).toBe(true);
    expect(schema.safeParse(distinctBeforeNormalization).success).toBe(false);
    expect(schema.safeParse(uniqueAfterNormalization)).toEqual({
      success: true,
      data: [{ kind: 'ready' }, { kind: 'ready-other' }],
    });
  });

  it('takes one input snapshot for an untransformed JSON leaf', () => {
    const schema = defineProtocolJsonValue({ maxSerializedUtf8Bytes: 128 });
    expect(schema.safeParse({ nested: ['ready'] }).success).toBe(true);

    const originalFreeze = Object.freeze;
    let frozenObjectCount = 0;
    Object.freeze = ((value: object) => {
      frozenObjectCount += 1;
      return originalFreeze(value);
    }) as typeof Object.freeze;

    let result: ReturnType<typeof schema.safeParse>;
    try {
      result = schema.safeParse({ nested: ['ready'] });
    } finally {
      Object.freeze = originalFreeze;
    }

    expect(result.success).toBe(true);
    // One object and one array form the input snapshot; the third freeze is
    // the immutable parse-result envelope. A duplicate leaf or final snapshot
    // would raise this count.
    expect(frozenObjectCount).toBe(3);
  });

  it('projects typed additional properties through object parse results', () => {
    const values = defineProtocolObject({}, {
      policy: 'additive-open/preserve',
      additionalProperties: defineProtocolLiteral('ready'),
    });

    expectTypeOf(values.parse({})).toEqualTypeOf<Readonly<Record<string, 'ready'>>>();
    expect(values.parse({ first: 'ready' })).toEqual({ first: 'ready' });
    expect(values.safeParse({ first: 'other' }).success).toBe(false);
    expect(values.safeParse(['ready']).success).toBe(false);
  });

  it('keeps heterogeneous known fields constructible with typed preserved values', () => {
    const values = defineProtocolObject({
      state: defineProtocolLiteral('ready'),
    }, {
      policy: 'additive-open/preserve',
      additionalProperties: defineProtocolNumber({ integer: true, minimum: 0 }),
    });
    type Input = typeof values extends ProtocolComposableSchema<infer TInput, infer _TOutput>
      ? TInput
      : never;
    const input: Input = { state: 'ready', attempt: 1 };
    const output: ReturnType<typeof values.parse> = { state: 'ready', attempt: 1 };

    expectTypeOf<typeof input.state>().toEqualTypeOf<'ready'>();
    expectTypeOf<typeof output.state>().toEqualTypeOf<'ready'>();
    expectTypeOf<typeof input.attempt>().toEqualTypeOf<number | 'ready'>();
    expectTypeOf<typeof output.attempt>().toEqualTypeOf<number | 'ready'>();
    expect(input).toEqual({ state: 'ready', attempt: 1 });
    expect(output).toEqual({ state: 'ready', attempt: 1 });
  });

  it('does not retain a second root-publishing constructor', () => {
    expect(protocolComposableKernel).not.toHaveProperty('defineProtocolSchema');
  });

  it('keeps one neutral Protocol schema parser and JSON Schema projection', () => {
    const identity = defineProtocolObject({
      kind: defineProtocolLiteral('identity'),
    }, { policy: 'closed' });

    expect(identity.safeParse({ kind: 'identity' })).toEqual({
      success: true,
      data: { kind: 'identity' },
    });
    expect(identity.safeParse({ kind: 'other' })).toMatchObject({
      success: false,
      error: { issues: [{ path: ['kind'] }] },
    });
    expect(identity.jsonSchema).toEqual({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: { kind: { const: 'identity' } },
      required: ['kind'],
      additionalProperties: false,
    });
    expect(Object.isFrozen(identity.jsonSchema)).toBe(true);
  });

  it('publishes each SDK-facing canonical root through the same parser and frozen schema projection', () => {
    const contribution = { pluginId: 'happier.test', localId: 'entry' };
    const roots: readonly Readonly<{
      schema: Readonly<{ safeParse(value: unknown): unknown }>;
      value: unknown;
    }>[] = [
      {
        schema: PluginTargetedContributionSelectionV1Schema,
        value: {
          target: {
            pluginId: 'happier.test',
            sourceCustody: { kind: 'development', registeredRootId: 'test-root' },
          },
          point: { pointId: 'point', protocol: { id: 'happier.test/point', version: 1 } },
          contributor: {
            pluginId: 'happier.test',
            contributionId: 'entry',
            sourceCustody: { kind: 'development', registeredRootId: 'test-root' },
          },
        },
      },
      { schema: PluginContributionIdentityV1Schema, value: contribution },
      {
        schema: QualifiedConnectedAccountRefSchema,
        value: { service: contribution, accountId: 'account' },
      },
      { schema: AgentPermissionIntentV1Schema, value: 'default' },
      { schema: SessionIdSchema, value: 'session' },
      { schema: AutomationIdV1Schema, value: 'automation' },
    ];

    for (const { schema, value } of roots) {
      const jsonSchema = Reflect.get(schema, 'jsonSchema');
      expect(jsonSchema).toMatchObject({
        $schema: 'http://json-schema.org/draft-07/schema#',
      });
      expect(Object.isFrozen(jsonSchema)).toBe(true);
      expect(schema.safeParse(value)).toMatchObject({ success: true, data: value });
    }
  });
});
