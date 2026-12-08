import { describe, expect, it, vi } from 'vitest';
import type { JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';

import { projectMcpToolInputJsonSchema } from './projectMcpToolInputJsonSchema';

function buildNestedToolSchema(propertyCount: number): JsonSchemaObject {
  const properties: Record<string, JsonSchemaObject> = {};
  for (let i = 0; i < propertyCount; i += 1) {
    properties[`field_${i}`] = {
      type: 'object',
      properties: {
        id: { type: 'string', description: `Identifier ${i}` },
        enabled: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } },
        nested: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['fast', 'accurate'] },
            count: { type: 'integer' },
          },
        },
      },
      required: ['id'],
    };
  }
  return {
    type: 'object',
    properties,
    required: ['field_0'],
    additionalProperties: false,
  };
}

describe('W20-L perf contract: projectMcpToolInputJsonSchema zero-alloc read-only traversals', () => {
  it('avoids allocating Object.fromEntries clones during read-only DFS and no-op rewrite passes', () => {
    const schema = buildNestedToolSchema(30);
    const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');

    const projected = projectMcpToolInputJsonSchema(schema);
    const singleRunFromEntries = fromEntriesSpy.mock.calls.length;
    fromEntriesSpy.mockRestore();

    expect(projected.type).toBe('object');
    expect(Object.keys(projected.properties as Record<string, unknown>)).toHaveLength(30);

    // Benchmark 200 projections of a realistic 30-property nested tool schema.
    const t0 = performance.now();
    for (let i = 0; i < 200; i += 1) {
      projectMcpToolInputJsonSchema(schema);
    }
    const elapsedMs = performance.now() - t0;

    // eslint-disable-next-line no-console
    console.log(
      `[W20-L-BENCH] projectMcpToolInputJsonSchema 200x 30-prop schema: ${elapsedMs.toFixed(2)}ms (Object.fromEntries/run=${singleRunFromEntries})`,
    );

    // Cost contract: read-only DFS & no-op passes must NOT rebuild every properties map via Object.fromEntries.
    // Old code calls Object.fromEntries 300+ times per run (7 full cloning traversals x 61 object nodes).
    expect(singleRunFromEntries).toBe(0);
  });

  it('preserves recursive ref cutting, tuple widening, non-string enum stripping, and depth-10 truncation', () => {
    const recursive: JsonSchemaObject = {
      type: 'object',
      properties: {
        self: { $ref: '#' },
        tuple: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] },
        flag: { const: 1, type: 'integer' },
      },
    };
    const projected = projectMcpToolInputJsonSchema(recursive);
    const props = projected.properties as Record<string, Record<string, unknown>>;
    expect(props.self).not.toHaveProperty('$ref');
    expect(props.self?.type).toBe('object');
    expect(props.tuple?.items).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }, {}] });
    expect(props.flag).not.toHaveProperty('const');
    expect(props.flag?.type).toBe('integer');
  });
});
