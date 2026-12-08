import { describe, expect, it } from 'vitest';

import { decodeBundledDeclarationJson, encodeBundledDeclarationJson } from './bundledDeclarationJsonCodec.mjs';

describe('bundledDeclarationJsonCodec', () => {
  it('deduplicates repeated subtrees across actions, preserves top-level identity, and hydrates losslessly', () => {
    const sharedSchema = {
      type: 'object',
      properties: {
        serverId: { type: 'string', minLength: 1, maxLength: 128 },
        errorClass: { type: 'string', enum: ['Error', 'TypeError', 'RangeError', 'TimeoutError'] },
        retryable: { type: 'boolean' },
      },
      required: ['serverId', 'retryable'],
      additionalProperties: false,
    };
    const declaration = {
      pluginId: 'happier.fixture',
      pluginVersion: '1.0.0',
      normalizedManifest: {
        id: 'happier.fixture',
        contributes: {
          actions: [
            { id: 'one', inputSchema: sharedSchema, resultSchema: structuredClone(sharedSchema) },
            { id: 'two', inputSchema: structuredClone(sharedSchema), resultSchema: structuredClone(sharedSchema) },
            { id: 'three', inputSchema: structuredClone(sharedSchema), resultSchema: structuredClone(sharedSchema) },
          ],
        },
      },
    };

    const rawBytes = JSON.stringify(declaration).length;
    const encoded = encodeBundledDeclarationJson(declaration);
    const encodedText = JSON.stringify(encoded);
    expect(encodedText.length).toBeLessThan(rawBytes * 0.55);
    // Raw JSON still exposes top-level identity fields like `pluginId`.
    expect(JSON.parse(encodedText).pluginId).toBe('happier.fixture');

    const decoded = decodeBundledDeclarationJson(JSON.parse(encodedText)) as typeof declaration;
    expect(decoded).toEqual(declaration);
    // Pooled subtrees share immutable references in memory to cut JS heap footprint.
    expect(decoded.normalizedManifest.contributes.actions[0]!.inputSchema)
      .toBe(decoded.normalizedManifest.contributes.actions[1]!.inputSchema);
  });

  it('passes through legacy plain declarations and preserves literal $r objects safely', () => {
    const legacy = { pluginId: 'happier.legacy', literal: { $r: 42 }, nested: { $r: 7, extra: true } };
    expect(decodeBundledDeclarationJson(legacy)).toEqual(legacy);

    const repeated = {
      pluginId: 'happier.escape',
      a: { payload: { $r: 0 }, label: 'repeated-object-payload-long-enough-to-pool' },
      b: { payload: { $r: 0 }, label: 'repeated-object-payload-long-enough-to-pool' },
    };
    const roundTripped = decodeBundledDeclarationJson(JSON.parse(JSON.stringify(encodeBundledDeclarationJson(repeated))));
    expect(roundTripped).toEqual(repeated);
  });
});
