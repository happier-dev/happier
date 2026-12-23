import { describe, expect, it, vi } from 'vitest';
import { PluginJsonValueV2Schema } from './jsonSchema.js';

import { forEachJsonSchemaChild, zodSchemaToJsonSchemaObject, type JsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { SessionRunStreamReadEnvelopeSchema } from '../../sessions/control/contract.js';

describe('Plugin JSON Schema projection in the Run stream', () => {
  it.each(['draft-7', 'draft-2020-12'] as const)('projects the constraint declaration in %s', (target) => {
    const projection = zodSchemaToJsonSchemaObject(SessionRunStreamReadEnvelopeSchema, { target });
    const constraints: unknown[] = [];
    const visit = (node: unknown): void => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      const schema = node as JsonSchemaObject;
      const properties = schema.properties as JsonSchemaObject | undefined;
      const constraint = properties?.['x-happier-value-constraints'];
      if (constraint !== undefined) constraints.push(constraint);
      forEachJsonSchemaChild(schema, visit);
    };
    visit(projection);

    expect(constraints).toContainEqual(expect.objectContaining({
      type: 'array',
      items: expect.objectContaining({
        type: 'object',
        required: ['kind', 'left', 'right'],
        additionalProperties: false,
      }),
    }));
  });
});

describe('PluginJsonValueV2Schema direct traversal', () => {
  it('parses valid nested JSON with a single Object.keys pass per object and preserves error paths', () => {
    const input = {
      a: 'hello',
      b: 42,
      c: true,
      d: null,
      nested: { x: [1, 'two', false, null, { deep: 'ok' }] },
    };
    const keysSpy = vi.spyOn(Object, 'keys');
    let parsed: ReturnType<typeof PluginJsonValueV2Schema.safeParse>;
    let keysCount = -1;
    let intermediateCopyEnumerations = -1;
    try {
      parsed = PluginJsonValueV2Schema.safeParse(input);
      keysCount = keysSpy.mock.calls.length;
      intermediateCopyEnumerations = keysSpy.mock.calls.filter(
        ([arg]) => arg !== input && arg !== input.nested && arg !== input.nested.x[4],
      ).length;
    } finally {
      keysSpy.mockRestore();
    }
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual(input);
      expect(parsed.data).not.toBe(input);
      (parsed.data as Record<string, unknown>).a = 'mutated';
      expect(input.a).toBe('hello');
    }
    // 3 plain objects: root, nested, deep — inspected directly with zero intermediate z.record copy enumeration.
    expect(keysCount).toBe(3);
    expect(intermediateCopyEnumerations).toBe(0);

    const badNested = PluginJsonValueV2Schema.safeParse({ ok: [1, { bad: Number.NaN }] });
    expect(badNested.success).toBe(false);
    if (!badNested.success) {
      expect(badNested.error.issues[0]?.path).toEqual(['ok', 1, 'bad']);
    }

    const badUndef = PluginJsonValueV2Schema.safeParse({ missing: undefined });
    expect(badUndef.success).toBe(false);
    if (!badUndef.success) {
      expect(badUndef.error.issues[0]?.path).toEqual(['missing']);
    }

    const badDate = PluginJsonValueV2Schema.safeParse({ when: new Date(0) });
    expect(badDate.success).toBe(false);
    if (!badDate.success) {
      expect(badDate.error.issues[0]?.path).toEqual(['when']);
    }

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const badCycle = PluginJsonValueV2Schema.safeParse(cyclic);
    expect(badCycle.success).toBe(false);
    if (!badCycle.success) {
      expect(badCycle.error.issues[0]?.path).toEqual(['self']);
    }
  });
});
