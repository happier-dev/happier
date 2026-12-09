import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import * as actionCatalog from '@happier-dev/protocol/actions/actionCatalog';
import * as compactSchemaModule from './compactToolJsonSchema';
import { toMcpToolObjectSchema } from './toolSchemas';

describe('toolSchemas cached & lazy outputSchema projection cost contract', () => {
  it('caches outputSchema adapter creation and compacts its JSON schema once across repeated calls and tools/list projections', () => {
    const outputSchema = z.object({
      id: z.string(),
      items: z.array(z.object({ name: z.string(), count: z.number() })),
      secondary: z.array(z.object({ name: z.string(), count: z.number() })),
    });

    const projectSpy = vi.spyOn(actionCatalog, 'projectActionOutputJsonSchema');
    const compactSpy = vi.spyOn(compactSchemaModule, 'compactToolJsonSchema');
    try {
      const adapters: Array<ReturnType<typeof toMcpToolObjectSchema>> = [];
      for (let i = 0; i < 20; i += 1) {
        adapters.push(toMcpToolObjectSchema(outputSchema, 'outputSchema'));
      }
      expect(adapters[0]).toBeDefined();
      expect(adapters[19]).toBe(adapters[0]);

      // Project JSON schema 20 times (e.g. repeated tools/list calls across request servers).
      const projectedDocs: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 20; i += 1) {
        const out: Record<string, unknown> = {};
        adapters[i]!._zod.processJSONSchema?.({} as never, out, {} as never);
        projectedDocs.push(out);
      }
      expect(projectedDocs[0]).toHaveProperty('anyOf');
      expect(projectedDocs[19]).toEqual(projectedDocs[0]);

      // BEFORE: 20 projectActionOutputJsonSchema + 20 compactToolJsonSchema runs (each JSON.stringify + JSON.parse + DFS).
      // AFTER: 1 cached projection + 1 cached compaction total.
      expect(projectSpy.mock.calls.length).toBe(1);
      expect(compactSpy.mock.calls.length).toBe(1);
    } finally {
      projectSpy.mockRestore();
      compactSpy.mockRestore();
    }
  });
});
