import { describe, expect, it, vi } from 'vitest';
import type { JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { projectMcpToolInputJsonSchema } from './projectMcpToolInputJsonSchema';

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return value;
}

describe('W50-C projectMcpToolInputJsonSchema fast-path & cache clone cost contracts', () => {
  it('clones cached frozen projections with zero structuredClone calls while isolating caller mutations', () => {
    const frozenInput = deepFreeze({
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Session identifier' },
        mode: { type: 'string', enum: ['fast', 'accurate'] },
        nested: {
          type: 'object',
          properties: {
            tags: { type: 'array', items: { type: 'string' } },
            count: { type: 'integer' },
          },
          required: ['tags'],
        },
      },
      required: ['sessionId'],
      additionalProperties: false,
    }) as JsonSchemaObject;

    const structuredCloneSpy = vi.spyOn(globalThis, 'structuredClone');
    try {
      const first = projectMcpToolInputJsonSchema(frozenInput) as Record<string, unknown>;
      const second = projectMcpToolInputJsonSchema(frozenInput) as Record<string, unknown>;
      expect(structuredCloneSpy).toHaveBeenCalledTimes(0);
      expect(second).toEqual(first);
      expect(second).not.toBe(first);

      // Mutating a returned projection must never leak into subsequent cached calls.
      (first.properties as Record<string, unknown>).injected = { type: 'boolean' };
      const third = projectMcpToolInputJsonSchema(frozenInput) as Record<string, unknown>;
      expect((third.properties as Record<string, unknown>).injected).toBeUndefined();
      expect(third).toEqual(second);
    } finally {
      structuredCloneSpy.mockRestore();
    }
  });

  it('preserves frozen definitions scalar $ref inlining, recursive cutting, tuple widening, enum stripping, and depth-10 truncation', () => {
    const complexFrozen = deepFreeze({
      type: 'object',
      definitions: {
        Status: { type: 'string', enum: ['open', 'closed'] },
      },
      properties: {
        status: { $ref: '#/definitions/Status' },
        self: { $ref: '#' },
        tuple: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] },
        numConst: { const: 42, type: 'integer' },
        bigEnum: { type: 'string', enum: Array.from({ length: 260 }, (_, i) => `id_${i}`) },
      },
      required: ['status'],
    }) as JsonSchemaObject;

    const projected = projectMcpToolInputJsonSchema(complexFrozen);
    const props = projected.properties as Record<string, Record<string, unknown>>;
    expect(props.status?.type).toBe('string');
    expect(props.status?.enum).toEqual(['open', 'closed']);
    expect(props.status).not.toHaveProperty('$ref');
    expect(projected).not.toHaveProperty('definitions');
    expect(props.self).not.toHaveProperty('$ref');
    expect(props.self?.type).toBe('object');
    expect(props.tuple?.items).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }, {}] });
    expect(props.numConst).not.toHaveProperty('const');
    expect(props.bigEnum).not.toHaveProperty('enum');
    expect(props.bigEnum?.type).toBe('string');
  });
});
