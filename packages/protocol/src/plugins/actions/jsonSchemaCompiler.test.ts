import { describe, expect, it, vi } from 'vitest';
import AjvCore from 'ajv/dist/core.js';
import { CodeGen } from 'ajv/dist/compile/codegen/index.js';
import { Session } from 'node:inspector';
import { setImmediate } from 'node:timers/promises';
import { getHeapSnapshot } from 'node:v8';

import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { decodeExecutionRunProfileResult } from '../../execution/runs/resultContract.js';
import { ReviewModelFindingSchema } from '../../reviews/ReviewFinding.js';
import { compilePluginActionInputJsonSchema, compileProtocolJsonSchema } from './jsonSchemaCompiler.js';
import {
  HAPPIER_MAX_SERIALIZED_UTF8_BYTES_KEYWORD,
  HAPPIER_MAX_UTF8_BYTES_KEYWORD,
  normalizePluginJsonSchema,
} from './protocolComposableSchema.js';

describe('Protocol JSON Schema compiler lifetime', () => {
  it('separates normalized recovery fields even after compiling an equal unmarked document', () => {
    const schema = normalizePluginJsonSchema({
      type: 'object',
      properties: {
        runId: { type: 'string' },
        recovery: { type: 'object', properties: { attempt: { type: 'number' } }, required: ['attempt'] },
      },
      required: ['runId'],
      additionalProperties: false,
    });
    const compile = vi.spyOn(AjvCore.prototype, 'compile');
    try {
      compileProtocolJsonSchema(structuredClone(schema), 'draft-07');
      const validate = compileProtocolJsonSchema(schema, 'draft-07');
      expect(validate({ runId: 'run', recovery: { attempt: 1 } })).toBe(true);
      expect(compile.mock.calls).toHaveLength(2);
      expect(compile.mock.calls[1]?.[0]).toMatchObject({
        properties: { recovery: { $ref: '#/definitions/property:1' } },
      });
    } finally {
      compile.mockRestore();
    }
  });

  it('keeps the Run result issue on the declared finding field when operands repeat', () => {
    const finding = zodSchemaToJsonSchemaObject(ReviewModelFindingSchema, { target: 'draft-7' });
    const schema = normalizePluginJsonSchema({
      type: 'object',
      properties: {
        findings: { type: 'array', items: finding },
        draftFindings: { type: 'array', items: finding },
      },
      required: ['findings'],
      additionalProperties: false,
    });
    const value = {
      findings: [{ id: 'f1', title: 42, summary: 'Check the value.', severity: 'high', category: 'correctness' }],
    };
    const validateAction = compilePluginActionInputJsonSchema(schema);
    expect(validateAction(value)).toBe(false);
    const decoded = decodeExecutionRunProfileResult(JSON.stringify(value), { kind: 'json', schema });
    expect(decoded).toMatchObject({
      ok: false,
      reason: 'schema_mismatch',
      issues: [{ schemaPath: '#/properties/findings/items/properties/title/type', keyword: 'type' }],
    });
  });

  it('passes one copy of a shared Action operand to the engine across required and recovery fields', () => {
    const shared = {
      type: 'object',
      properties: {
        session: { type: 'string', pattern: '^schema-sharing-session-[a-z]+$' },
        directory: { type: 'string', minLength: 1 },
      },
      required: ['session', 'directory'],
      additionalProperties: false,
    };
    const schema = normalizePluginJsonSchema({
      type: 'object',
      properties: {
        start: shared,
        resumeStart: structuredClone(shared),
        resumeReview: structuredClone(shared),
      },
      required: ['start'],
      additionalProperties: false,
    });

    const compile = vi.spyOn(AjvCore.prototype, 'compile');
    try {
      const validate = compilePluginActionInputJsonSchema(schema);
      const operand = { session: 'schema-sharing-session-active', directory: '/workspaces/project' };
      expect(validate({ start: operand })).toBe(true);
      expect(validate({ start: operand, resumeReview: operand })).toBe(true);
      expect(validate({ start: operand, resumeStart: { ...operand, session: 'invalid' } })).toBe(false);
      expect(validate({ start: { ...operand, extra: true } })).toBe(false);
      const declarations = JSON.stringify(compile.mock.calls.map(([declaration]) => declaration));
      expect(declarations.match(/schema-sharing-session-/g)).toHaveLength(1);
    } finally {
      compile.mockRestore();
    }
  });

  it.each(['draft-07', 'draft-2020-12'] as const)(
    'admits cold %s schemas without rewriting the generated validator AST',
    dialect => {
      // Observe the real compiler's optional rewrite passes, leaving compilation and validation intact.
      // Large configured-action schemas otherwise spend seconds rewriting code before dispatch.
      const optimize = vi.spyOn(CodeGen.prototype, 'optimize');
      try {
        const validate = compileProtocolJsonSchema({
          $id: `https://happier.dev/tests/cold-schema-admission/${dialect}`,
          type: 'object', properties: { name: { type: 'string', minLength: 1 } },
          required: ['name'], additionalProperties: false,
        }, dialect);
        expect(validate({ name: 'Révision 東京' })).toBe(true);
        expect(validate({ name: '' })).toBe(false);
        expect(validate({ name: 'valid', extra: true })).toBe(false);
        expect(optimize.mock.calls.length).toBeGreaterThan(0);
        expect(optimize.mock.calls.reduce((passes, [count = 1]) => passes + count, 0)).toBe(0);
      } finally {
        optimize.mockRestore();
      }
    },
  );
  it.each(['draft-07', 'draft-2020-12'] as const)(
    'retains only live %s schemas and validators across balanced mount cycles',
    async dialect => {
      const inspector = new Session();
      inspector.connect();
      // Observe the real AJV engines without keeping them alive in spy history.
      const compile = vi.spyOn(AjvCore.prototype, 'compile');
      const engines: WeakRef<AjvCore>[] = [];
      const seen = new WeakSet<AjvCore>();
      const schemas: WeakRef<object>[] = [];
      const validators: WeakRef<object>[] = [];
      const id = `https://happier.dev/tests/compiler-retirement/${dialect}`;
      const liveSchema = { $id: id, type: 'integer', minimum: 2 };
      const live = compileProtocolJsonSchema(liveSchema, dialect);
      const mountAndRetire = () => {
        // Match TABLEAK-PROD's 20/40/60 retired-schema reproduction, including
        // remounts with equal content but fresh declaration identities.
        for (let mount = 0; mount < 20; mount++) {
          const schema = { $id: id, type: 'string', format: 'email' };
          const validate = compileProtocolJsonSchema(schema, dialect);
          expect(validate('person@example.com')).toBe(true);
          expect(validate(2)).toBe(false);
          schemas.push(new WeakRef(schema));
          validators.push(new WeakRef(validate));
          expect(compileProtocolJsonSchema(liveSchema, dialect)).toBe(live);
        }
        for (const engine of compile.mock.contexts) {
          if (!(engine instanceof AjvCore)) throw new Error('Expected a real AJV compilation context');
          if (!seen.has(engine)) {
            seen.add(engine);
            engines.push(new WeakRef(engine));
          }
        }
        compile.mockClear();
      };
      const liveScopeEntries = () => engines.reduce((total, ref) => {
        const engine = ref.deref();
        const scope: Record<string, unknown> = engine?.scope.get() ?? {};
        const entries = Array.isArray(scope.schema) ? scope.schema : [];
        return total + entries.filter(schema => schema?.$id === id).length;
      }, 0);
      const collectGarbage = () => new Promise<void>((resolve, reject) => inspector.post('HeapProfiler.collectGarbage', error => {
        if (error) reject(error);
        else resolve();
      }));
      try {
        for (let cycle = 0; cycle < 3; cycle++) {
          mountAndRetire();
          // WeakRef targets survive their current job; cross that boundary
          // before forcing real V8 GC, without a time-based settling sleep.
          await setImmediate();
          await collectGarbage();
          // Allow weak/ephemeron cleanup from the first collection to settle.
          await setImmediate();
          await collectGarbage();
          expect.soft(schemas.filter(ref => ref.deref()).length, `cycle ${cycle}`).toBe(0);
          expect.soft(validators.filter(ref => ref.deref()).length, `cycle ${cycle}`).toBe(0);
          expect.soft(liveScopeEntries()).toBeLessThanOrEqual(1);
          expect(live(2)).toBe(true);
          expect(live(1)).toBe(false);
        }
      } finally {
        compile.mockRestore();
        inspector.disconnect();
      }
    },
  );

  it('lets go of normalized schemas nobody holds any more and keeps reusing a live one', async () => {
    const inspector = new Session();
    inspector.connect();
    const declare = (title: string) => ({ type: 'object', title, properties: { name: { type: 'string' } } });
    const live = normalizePluginJsonSchema(declare('live'));
    const retired: WeakRef<object>[] = [];
    const prepareAndRetire = () => {
      for (let index = 0; index < 5; index++) {
        const normalized = normalizePluginJsonSchema(declare(`retired ${index}`));
        expect(compileProtocolJsonSchema(normalized, 'draft-07')({ name: 'Al' })).toBe(true);
        retired.push(new WeakRef(normalized));
      }
    };
    const collectGarbage = () => new Promise<void>((resolve, reject) => inspector.post('HeapProfiler.collectGarbage', error => {
      if (error) reject(error);
      else resolve();
    }));
    try {
      prepareAndRetire();
      for (let pass = 0; pass < 2; pass++) {
        await setImmediate();
        await collectGarbage();
      }
      expect(retired.filter(ref => ref.deref()).length).toBe(0);
      expect(normalizePluginJsonSchema(declare('live'))).toBe(live);
    } finally {
      inspector.disconnect();
    }
  });

  it.each(['draft-07', 'draft-2020-12'] as const)(
    'reuses a %s schema identity while isolating distinct schemas with equal IDs',
    dialect => {
      const id = `https://happier.dev/tests/compiler-lifetime/${dialect}`;
      const schema = { $id: id, type: 'string', format: 'email' };
      const first = compileProtocolJsonSchema(schema, dialect);
      expect(compileProtocolJsonSchema(schema, dialect)).toBe(first);
      const second = compileProtocolJsonSchema({ $id: id, type: 'integer', minimum: 2 }, dialect);
      expect(first('person@example.com')).toBe(true);
      expect(first('invalid')).toBe(false);
      expect(first(2)).toBe(false);
      expect(second(2)).toBe(true);
      expect(second(1)).toBe(false);
      expect(second('person@example.com')).toBe(false);
    },
  );

  it.each(['draft-07', 'draft-2020-12'] as const)(
    'compiles equal %s content once while a validator for it is alive, whatever the schema identity',
    dialect => {
      // Normalization and parsing hand the compiler a fresh object for the same
      // declaration; each must not build and compile another AJV engine.
      const compile = vi.spyOn(AjvCore.prototype, 'compile');
      // One AJV engine per compiled schema content; count engines, not AJV's internal compiles.
      const engines = () => new Set(compile.mock.contexts).size;
      try {
        const declare = () => ({ type: 'object', properties: { name: { type: 'string', minLength: 2 } }, required: ['name'] });
        const first = compileProtocolJsonSchema(declare(), dialect);
        const second = compileProtocolJsonSchema(declare(), dialect);
        const prepared = compileProtocolJsonSchema(declare(), dialect, schema => schema);
        expect(engines()).toBe(1);
        expect(second).toBe(first);
        expect(prepared).toBe(first);
        expect(first({ name: 'Al' })).toBe(true);
        expect(first({ name: 'A' })).toBe(false);
        // Different content (or a preparation that changes it) still compiles its own validator.
        const other = compileProtocolJsonSchema({ type: 'string' }, dialect);
        const narrowed = compileProtocolJsonSchema(declare(), dialect, schema => ({ ...schema, additionalProperties: false }));
        expect(engines()).toBe(3);
        expect(other).not.toBe(first);
        expect(narrowed({ name: 'Al', extra: 1 })).toBe(false);
        expect(first({ name: 'Al', extra: 1 })).toBe(true);
      } finally {
        compile.mockRestore();
      }
    },
  );

  it.each(['draft-07', 'draft-2020-12'] as const)(
    'builds no keyword meta-schema validator per %s engine and still refuses invalid keyword values',
    dialect => {
      // Every distinct content owns an engine (P03-COLDSTART2); a cold UI load builds ~50.
      // Keyword values are checked where the keyword compiles, so an engine compiles only its schema.
      const compile = vi.spyOn(AjvCore.prototype, 'compile');
      try {
        for (const maximum of [8, 16, 32]) {
          const validate = compileProtocolJsonSchema({
            type: 'object',
            properties: { name: { type: 'string', enum: ['a', 'bb'], [HAPPIER_MAX_UTF8_BYTES_KEYWORD]: maximum } },
            [HAPPIER_MAX_SERIALIZED_UTF8_BYTES_KEYWORD]: maximum * 4,
          }, dialect);
          expect(validate({ name: 'bb' })).toBe(true);
          expect(validate({ name: 'c' })).toBe(false);
        }
        expect(compile.mock.calls.filter(call => call[1] === true)).toHaveLength(0);
      } finally {
        compile.mockRestore();
      }
      expect(compileProtocolJsonSchema({ type: 'string', [HAPPIER_MAX_UTF8_BYTES_KEYWORD]: 2 }, dialect)('ééé')).toBe(false);
      expect(compileProtocolJsonSchema({ [HAPPIER_MAX_SERIALIZED_UTF8_BYTES_KEYWORD]: 4 }, dialect)('ab')).toBe(true);
      for (const invalid of [0, 1.5, -1, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => compileProtocolJsonSchema({ type: 'string', [HAPPIER_MAX_UTF8_BYTES_KEYWORD]: invalid }, dialect)).toThrow();
        expect(() => compileProtocolJsonSchema({ [HAPPIER_MAX_SERIALIZED_UTF8_BYTES_KEYWORD]: invalid }, dialect)).toThrow();
      }
      expect(() => compileProtocolJsonSchema({ type: 'string', enum: [] }, dialect)).toThrow();
      expect(() => compileProtocolJsonSchema({ type: 'string', enum: 'a' }, dialect)).toThrow();
    },
  );

  it.each(['draft-07', 'draft-2020-12'] as const)(
    'isolates %s local references and recovers after a failed compilation',
    dialect => {
      const id = `https://happier.dev/tests/compiler-references/${dialect}/`;
      const first = compileProtocolJsonSchema({
        $id: id, $defs: { value: { $id: 'value', type: 'string' } }, $ref: 'value',
      }, dialect);
      expect(() => compileProtocolJsonSchema({ $id: id, type: 'invalid' }, dialect)).toThrow();
      const second = compileProtocolJsonSchema({
        $id: id, $defs: { value: { $id: 'value', type: 'integer' } }, $ref: 'value',
      }, dialect);
      expect(first('first')).toBe(true);
      expect(first(2)).toBe(false);
      expect(second(2)).toBe(true);
      expect(second('first')).toBe(false);
    },
  );

  it.each(['draft-07', 'draft-2020-12'] as const)(
    'deduplicates equal %s schema content without retaining serialized JSON strings as map keys',
    async dialect => {
      const prefix = `HEAP_KEY_PROBE_${dialect}_`;
      const makeSchema = (suffix: string) => ({
        type: 'object',
        description: `${prefix}${'x'.repeat(65_536)}_${suffix}`,
        properties: { name: { type: 'string', minLength: 1 } },
        required: ['name'],
      });
      const first = compileProtocolJsonSchema(makeSchema('a'), dialect);
      const duplicate = compileProtocolJsonSchema(makeSchema('a'), dialect);
      const distinct = compileProtocolJsonSchema(makeSchema('b'), dialect);
      expect(duplicate).toBe(first);
      expect(distinct).not.toBe(first);
      expect(first({ name: 'ok' })).toBe(true);
      expect(distinct({ name: '' })).toBe(false);

      const inspector = new Session();
      inspector.connect();
      const collectGarbage = () => new Promise<void>((resolve, reject) => inspector.post('HeapProfiler.collectGarbage', error => {
        if (error) reject(error);
        else resolve();
      }));
      try {
        await setImmediate();
        await collectGarbage();
        await setImmediate();
        await collectGarbage();

        const snapshot = getHeapSnapshot();
        let text = '';
        for await (const chunk of snapshot) text += chunk.toString();
        const heapStrings = (JSON.parse(text) as { strings: string[] }).strings;
        // Look for the serialized JSON-stringified schema key (`{"type":"object","description":"HEAP_KEY_PROBE_...`),
        // constructed dynamically so this test frame never holds the searched literal itself.
        const serializedProbe = `${'{'}"type":"object","description":"${prefix}`;
        expect(heapStrings.some(entry => entry.includes(serializedProbe))).toBe(false);
      } finally {
        inspector.disconnect();
      }
    },
  );

  it('reuses one Draft 2020-12 meta-schema validator across distinct compiles while isolating schemas and enforcing meta-validation', () => {
    const getSchema = vi.spyOn(AjvCore.prototype, 'getSchema');
    try {
      const validators = Array.from({ length: 5 }, (_, index) => compileProtocolJsonSchema({
        ...(index % 2 === 0 ? { $schema: 'https://json-schema.org/draft/2020-12/schema' } : {}),
        $id: `https://happier.dev/tests/shared-meta-2020-12/${index}`,
        type: 'object',
        $defs: {
          payload: {
            type: 'string',
            format: 'byte',
            [HAPPIER_MAX_UTF8_BYTES_KEYWORD]: 8 + index,
          },
        },
        properties: {
          email: { type: 'string', format: 'email' },
          payload: { $ref: '#/$defs/payload' },
          tag: { const: `tag-${index}` },
        },
        required: ['email', 'payload', 'tag'],
        additionalProperties: false,
      }, 'draft-2020-12'));

      const metaSchemaCalls = getSchema.mock.calls.filter(
        ([key]) => key === 'https://json-schema.org/draft/2020-12/schema',
      );
      expect(metaSchemaCalls.length).toBeLessThanOrEqual(1);

      validators.forEach((validate, index) => {
        expect(validate({ email: 'person@example.com', payload: 'YWJj', tag: `tag-${index}` })).toBe(true);
        expect(validate({ email: 'not-an-email', payload: 'YWJj', tag: `tag-${index}` })).toBe(false);
        expect(validate({ email: 'person@example.com', payload: 'not!base64!', tag: `tag-${index}` })).toBe(false);
        expect(validate({ email: 'person@example.com', payload: 'YWJj', tag: `tag-${index + 1}` })).toBe(false);
      });

      // Invalid Draft 2020-12 schemas (with implicit, explicit, or trailing-# $schema),
      // bad $schema, unknown $schema, and unknown keywords must still fail closed.
      expect(() => compileProtocolJsonSchema({ type: 'not-a-type' }, 'draft-2020-12')).toThrow(/schema is invalid/u);
      expect(() => compileProtocolJsonSchema({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'not-a-type',
      }, 'draft-2020-12')).toThrow(/schema is invalid/u);
      expect(() => compileProtocolJsonSchema({
        $schema: 'https://json-schema.org/draft/2020-12/schema#',
        type: 'not-a-type',
      }, 'draft-2020-12')).toThrow(/schema is invalid/u);
      expect(() => compileProtocolJsonSchema({ $schema: 123, type: 'string' }, 'draft-2020-12')).toThrow(/\$schema must be a string/u);
      expect(() => compileProtocolJsonSchema({ $schema: 'https://happier.dev/unknown-meta', type: 'string' }, 'draft-2020-12')).toThrow();
      expect(() => compileProtocolJsonSchema({ type: 'string', unknownDraft2020Keyword: true }, 'draft-2020-12')).toThrow(/unknown keyword/u);

      // Valid compile after failures (including trailing-# alias) still succeeds cleanly.
      const trailingHashValid = compileProtocolJsonSchema({
        $schema: 'https://json-schema.org/draft/2020-12/schema#',
        type: 'string',
        minLength: 2,
      }, 'draft-2020-12');
      expect(trailingHashValid('ok')).toBe(true);
      expect(trailingHashValid('x')).toBe(false);
    } finally {
      getSchema.mockRestore();
    }
  });
});
