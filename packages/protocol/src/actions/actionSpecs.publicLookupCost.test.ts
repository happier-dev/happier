import { describe, expect, it, vi } from 'vitest';

describe('actionSpecs O(1) public/signed-root lookup cost', () => {
  it('evaluates PublicActionIdSchema, SignedRootActionIdSchema, and readExternalActionRequesterAccountContentDemandV1 without normalizing the entire Action catalog', async () => {
    vi.resetModules();
    const norm = await import('./actionSpecNormalization.js');
    const spy = vi.spyOn(norm, 'readActionSpecWithPublicExposure');
    try {
      const specs = await import('./actionSpecs.js');
      expect(specs.PublicActionIdSchema.safeParse('workflow.run.start').success).toBe(true);
      expect(specs.PublicActionIdSchema.safeParse('unknown.action.id').success).toBe(false);
      expect(specs.SignedRootActionIdSchema.safeParse('workflow.run.start').success).toBe(true);
      expect(specs.SignedRootActionIdSchema.safeParse('unknown.action.id').success).toBe(false);
      expect(specs.readExternalActionRequesterAccountContentDemandV1({
        actionId: 'workflow.run.start',
        input: {},
      })).toBe(false);
      // Before: materialized all ~150+ specs. After: only the single queried Action spec.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(5);
    } finally {
      spy.mockRestore();
    }
  }, 30_000);
});
