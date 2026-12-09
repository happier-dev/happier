import { describe, expect, it, vi } from 'vitest';
import * as actionCatalog from '@happier-dev/protocol/actions/actionCatalog';
import * as actionInputJsonSchema from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { ActionDefinitionSummaryV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import {
  HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI,
  registerHappierMcpResources,
} from './registerHappierMcpResources';

describe('registerHappierMcpResources catalog memoization and cost contract (W24-A)', () => {
  it('omits eager outputSchema/inputHints compilation, memoizes repeat reads, and reacts to dynamic visibility toggles', async () => {
    let reviewEnabled = true;
    const resources: Array<{
      handler: () => Promise<{ contents: Array<{ uri: string; mimeType: string; text: string }> }>;
    }> = [];

    registerHappierMcpResources(
      {
        registerResource: (_name, _uri, _config, handler) => {
          resources.push({ handler });
        },
      },
      {
        surface: 'agent',
        isActionEnabled: (id) => (id === 'review.start' ? reviewEnabled : true),
      },
    );

    const handler = resources[0]!.handler;
    const serializeSpy = vi.spyOn(actionCatalog, 'serializeActionSpec');
    const jsonSchemaSpy = vi.spyOn(actionInputJsonSchema, 'zodSchemaToJsonSchemaObject');
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const first = await handler();
      expect(first.contents).toHaveLength(1);
      expect(first.contents[0]?.uri).toBe(HAPPIER_MCP_ACTION_SPECS_RESOURCE_URI);
      expect(first.contents[0]?.mimeType).toBe('application/json');

      // Zero Zod -> JSON Schema projections on catalog resource read.
      expect(jsonSchemaSpy).toHaveBeenCalledTimes(0);

      const firstText = first.contents[0]!.text;
      // Compact catalog stays well under 3 MB (down from 21-24 MB).
      expect(Buffer.byteLength(firstText, 'utf8')).toBeLessThan(3 * 1024 * 1024);

      const firstParsed = JSON.parse(firstText) as { actionSpecs: Array<{ id: string; outputSchema?: unknown; inputHints: unknown }> };
      expect(firstParsed.actionSpecs.length).toBeGreaterThan(1000);
      expect(firstParsed.actionSpecs.some((spec) => spec.id === 'review.start')).toBe(true);
      expect(firstParsed.actionSpecs.every((spec) => spec.outputSchema === undefined)).toBe(true);
      expect(firstParsed.actionSpecs.every((spec) => spec.inputHints === null)).toBe(true);
      // Sample entries satisfy the canonical ActionDefinitionSummaryV1 contract.
      for (const sample of [firstParsed.actionSpecs[0], firstParsed.actionSpecs.find((s) => s.id === 'review.start')]) {
        expect(ActionDefinitionSummaryV1Schema.safeParse(sample).success).toBe(true);
      }

      // Repeat read with unchanged visibility: zero serializeActionSpec and zero JSON.stringify calls.
      serializeSpy.mockClear();
      stringifySpy.mockClear();
      const second = await handler();
      expect(second.contents[0]?.text).toBe(firstText);
      expect(serializeSpy).toHaveBeenCalledTimes(0);
      expect(stringifySpy).toHaveBeenCalledTimes(0);

      // Dynamic visibility change: reflects disabled action immediately while reusing per-spec serialized entries.
      reviewEnabled = false;
      const third = await handler();
      const thirdText = third.contents[0]!.text;
      expect(thirdText).not.toBe(firstText);
      expect(serializeSpy).toHaveBeenCalledTimes(0);
      expect(stringifySpy).toHaveBeenCalledTimes(0);
      const thirdParsed = JSON.parse(thirdText) as { actionSpecs: Array<{ id: string }> };
      expect(thirdParsed.actionSpecs.some((spec) => spec.id === 'review.start')).toBe(false);
      expect(thirdParsed.actionSpecs.length).toBe(firstParsed.actionSpecs.length - 1);

      // Repeat read in toggled state hits the compiled-payload cache directly.
      const fourth = await handler();
      expect(fourth.contents[0]?.text).toBe(thirdText);
      expect(serializeSpy).toHaveBeenCalledTimes(0);
      expect(stringifySpy).toHaveBeenCalledTimes(0);
    } finally {
      serializeSpy.mockRestore();
      jsonSchemaSpy.mockRestore();
      stringifySpy.mockRestore();
    }
  });
});
