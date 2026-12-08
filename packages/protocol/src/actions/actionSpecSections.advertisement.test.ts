import { describe, expect, it, vi } from 'vitest';
import Ajv from 'ajv';
import { ACTION_IDS } from './actionIds.js';
import { projectActionSchemaForToolAdvertisement } from './actionSpecSections.js';

describe('sectioned tool advertisement', () => {
  it.each(['definitions', '$defs'])('keeps root arguments while deferring %s grammar to discovery', keyword => {
    const source = { type: 'object', properties: {
      input: { $ref: `#/${keyword}/shape` },
      actionId: { type: 'string', enum: [...ACTION_IDS] },
      mode: { type: 'string', enum: ['read', 'write'] },
    }, required: ['input'], [keyword]: { shape: { type: 'object', properties: {
      secretField: { type: 'string' }, nested: { $ref: `#/${keyword}/shape` },
    }, required: ['secretField'] } }, default: { definitions: { literal: true }, $ref: 'literal' } };
    const before = JSON.stringify(source);
    const projected = projectActionSchemaForToolAdvertisement(source);
    expect(projected).toMatchObject({ type: 'object', properties: {
      input: { type: 'object' }, actionId: { type: 'string' }, mode: source.properties.mode,
    }, required: ['input'], default: source.default, description: expect.stringContaining('action_spec_get') });
    expect(projected[keyword]).toBeUndefined();
    expect((projected.properties as Record<string, Record<string, unknown>>).actionId.enum).toBeUndefined();
    expect(JSON.stringify(source)).toBe(before);
    const validate = new Ajv({ strict: false }).compile(projected);
    expect(validate({ input: { secretField: 'hello', nested: {} }, actionId: ACTION_IDS[0], mode: 'read' })).toBe(true);
    expect(validate({ input: 'wrong' })).toBe(false);
    // Catalog growth cannot add catalog ids or section bodies to the advertisement.
    expect(Buffer.byteLength(JSON.stringify(projected))).toBeLessThan(Buffer.byteLength(before));
  });

  it('loads actionSpecSections and reads complete sectioned specs without importing monolithic actionSpecs', async () => {
    vi.resetModules();
    vi.doMock('./actionSpecs.js', () => {
      throw new Error('actionSpecSections must not import monolithic actionSpecs');
    });
    try {
      const {
        projectActionSchemaForToolAdvertisement: projectTool,
        projectActionSpecSchemaSections: projectSections,
        readCompleteActionSpecV1: readComplete,
      } = await import('./actionSpecSections.js');

      const advertised = projectTool({
        type: 'object',
        properties: { shape: { $ref: '#/definitions/shape' } },
        definitions: { shape: { type: 'object', properties: { value: { type: 'string' } } } },
      });
      expect(advertised.definitions).toBeUndefined();

      const fullDefinition = {
        kindVersion: 1 as const,
        id: 'action.spec.get',
        title: 'Get action spec',
        description: 'Fixture discovery definition',
        safety: 'safe' as const,
        placements: [],
        slash: null,
        bindings: null,
        examples: null,
        inputHints: null,
        surfaces: {
          ui: true,
          voice: true,
          agent: true,
          mcp: true,
          cli: true,
          rpc: false,
          api: true,
          plugin: false,
        },
        inputSchema: {
          type: 'object',
          properties: { filter: { $ref: '#/definitions/filter' } },
          definitions: { filter: { type: 'object', properties: { query: { type: 'string' } } } },
        },
        outputSchema: {
          type: 'object',
          properties: { result: { $ref: '#/definitions/result' } },
          definitions: { result: { type: 'object', properties: { ok: { type: 'boolean' } } } },
        },
      };

      const restored = await readComplete({
        actionId: fullDefinition.id,
        read: async input => projectSections(fullDefinition, input.schemaPath),
      });
      expect(restored).toEqual(fullDefinition);

      await expect(readComplete({
        actionId: fullDefinition.id,
        read: async () => ({ unexpected: true }),
      })).rejects.toThrow();
    } finally {
      vi.doUnmock('./actionSpecs.js');
      vi.resetModules();
    }
  }, 60_000);
});
