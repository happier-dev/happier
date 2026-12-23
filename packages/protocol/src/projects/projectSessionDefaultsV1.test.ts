import { describe, expect, it } from 'vitest';
import { ProjectSessionDefaultsV1Schema } from './projectSessionDefaultsV1.js';

describe('Project Session defaults', () => {
  it('round-trips saved Start as and Subagents references alongside older defaults', () => {
    const defaults = { preferredLocalCheckout: 'own_worktree', startAsPresetId: 'web-review', subagentsCrewId: 'release' };
    expect(ProjectSessionDefaultsV1Schema.parse(defaults)).toEqual(defaults);
    expect(ProjectSessionDefaultsV1Schema.safeParse({ startAsPresetId: '' }).success).toBe(false);
    expect(ProjectSessionDefaultsV1Schema.safeParse({ subagentsCrewId: null }).success).toBe(false);
  });

  it('retains the deliberate local checkout choice on a Project defaults row', () => {
    expect(ProjectSessionDefaultsV1Schema.parse({ preferredLocalCheckout: 'own_worktree' }))
      .toEqual({ preferredLocalCheckout: 'own_worktree' });
    expect(ProjectSessionDefaultsV1Schema.safeParse({ preferredLocalCheckout: 'different' }).success).toBe(false);
  });
});
