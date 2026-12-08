import { describe, expect, it } from 'vitest';
import { ProjectSessionDefaultsV1Schema } from './projectSessionDefaultsV1.js';

describe('Project Session checkout preference', () => {
  it('retains the deliberate local checkout choice on a Project defaults row', () => {
    expect(ProjectSessionDefaultsV1Schema.parse({ preferredLocalCheckout: 'own_worktree' }))
      .toEqual({ preferredLocalCheckout: 'own_worktree' });
    expect(ProjectSessionDefaultsV1Schema.safeParse({ preferredLocalCheckout: 'different' }).success).toBe(false);
  });
});
