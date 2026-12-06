import { describe, expect, it } from 'vitest';

import { compileProtocolJsonSchema } from './jsonSchemaCompiler.js';
import { expandDeclaredInputAlternatives, resolveDeclaredInputLeaves } from './inputSchemaTraversal.js';
import { compactPluginJsonSchemaV2 } from './compactPluginJsonSchema.js';
import { isRecursivelyClosedPluginJsonSchemaV2, PluginJsonSchemaV2Schema, type PluginJsonSchemaV2 } from '../contributions/jsonSchema.js';

describe('compactPluginJsonSchemaV2 and $ref-aware inputSchemaTraversal', () => {
  it('hoists repeated subschemas into draft-07 definitions while preserving validation and input traversal', () => {
    const sharedAddress: PluginJsonSchemaV2 = {
      type: 'object',
      properties: {
        serverId: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-z0-9-]+$' },
        workspaceId: { type: 'string', minLength: 1, maxLength: 128 },
        retryable: { type: 'boolean' },
      },
      required: ['serverId', 'workspaceId'],
      additionalProperties: false,
    };
    const inline: PluginJsonSchemaV2 = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        primary: sharedAddress,
        fallback: structuredClone(sharedAddress),
        audit: structuredClone(sharedAddress),
      },
      required: ['primary'],
      additionalProperties: false,
    };

    const compacted = compactPluginJsonSchemaV2(inline);
    expect(JSON.stringify(compacted).length).toBeLessThan(JSON.stringify(inline).length);
    expect(compacted.definitions).toBeDefined();
    expect(PluginJsonSchemaV2Schema.safeParse(compacted).success).toBe(true);
    expect(isRecursivelyClosedPluginJsonSchemaV2(compacted)).toBe(true);

    const validateInline = compileProtocolJsonSchema(inline, 'draft-07');
    const validateCompact = compileProtocolJsonSchema(compacted, 'draft-07');
    const valid = { primary: { serverId: 'srv-1', workspaceId: 'ws-1', retryable: true } };
    const invalid = { primary: { serverId: '', workspaceId: 'ws-1' }, extra: 1 };
    expect(validateCompact(valid)).toBe(validateInline(valid));
    expect(validateCompact(invalid)).toBe(validateInline(invalid));

    // Traversal must resolve through hoisted $ref pointers cleanly.
    const leaves = resolveDeclaredInputLeaves(compacted, 'primary.serverId');
    expect(leaves).not.toBeNull();
    expect(leaves).toHaveLength(1);
    expect(leaves?.[0]?.type).toBe('string');
    expect(leaves?.[0]?.pattern).toBe('^[a-z0-9-]+$');
  });

  it('resolves $ref across union arms and guards against cyclic definitions', () => {
    const schema: PluginJsonSchemaV2 = {
      definitions: {
        armA: { type: 'object', properties: { kind: { const: 'a' }, target: { type: 'string' } }, required: ['kind', 'target'], additionalProperties: false },
        armB: { type: 'object', properties: { kind: { const: 'b' }, target: { type: 'string' } }, required: ['kind', 'target'], additionalProperties: false },
        recursive: { type: 'object', properties: { next: { $ref: '#/definitions/recursive' }, label: { type: 'string' } }, additionalProperties: false },
      },
      anyOf: [{ $ref: '#/definitions/armA' }, { $ref: '#/definitions/armB' }],
    };

    const arms = expandDeclaredInputAlternatives(schema);
    expect(arms).toHaveLength(2);
    const leaves = resolveDeclaredInputLeaves(schema, 'target');
    expect(leaves).toHaveLength(2);
    expect(leaves?.every(leaf => leaf.type === 'string')).toBe(true);

    const cyclicRoot: PluginJsonSchemaV2 = { $ref: '#/definitions/recursive', definitions: schema.definitions };
    expect(resolveDeclaredInputLeaves(cyclicRoot, 'next.label')?.[0]?.type).toBe('string');

    // Callers using Array.prototype.flatMap(expandDeclaredInputAlternatives) pass
    // (schema, index, array); traversal must ignore non-schema/non-Set extra args.
    const flatMapped = (leaves ?? []).flatMap(expandDeclaredInputAlternatives as unknown as (s: PluginJsonSchemaV2, i: number, a: readonly PluginJsonSchemaV2[]) => readonly PluginJsonSchemaV2[]);
    expect(flatMapped).toHaveLength(2);
    expect(flatMapped.every(arm => arm.type === 'string')).toBe(true);
  });

  it('preserves existing definitions and protects existing $ref target paths during compaction', () => {
    const sharedDetail: PluginJsonSchemaV2 = {
      type: 'object',
      properties: {
        code: { type: 'string', enum: ['timeout', 'network', 'invalid_response', 'cancelled'] },
        message: { type: 'string', minLength: 1, maxLength: 512 },
      },
      required: ['code', 'message'],
      additionalProperties: false,
    };
    const schema: PluginJsonSchemaV2 = {
      type: 'object',
      definitions: {
        existing: { type: 'string', minLength: 2 },
      },
      properties: {
        existingField: { $ref: '#/definitions/existing' },
        first: sharedDetail,
        second: structuredClone(sharedDetail),
        aliasToFirst: { $ref: '#/properties/first' },
      },
      additionalProperties: false,
    };

    const compacted = compactPluginJsonSchemaV2(schema);
    expect(compacted.definitions?.existing).toEqual({ type: 'string', minLength: 2 });
    // Existing pointer `#/properties/first` must stay valid.
    const validate = compileProtocolJsonSchema(compacted, 'draft-07');
    expect(validate({
      existingField: 'ok',
      first: { code: 'timeout', message: 'slow' },
      second: { code: 'network', message: 'down' },
      aliasToFirst: { code: 'cancelled', message: 'stop' },
    })).toBe(true);
    expect(validate({ existingField: 'x' })).toBe(false);
  });
});
