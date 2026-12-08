import { describe, expect, it } from 'vitest';

import { USE_CASES, USE_CASE_GROUPS } from './useCases';

describe('the /use-cases groups', () => {
  it('place every story in exactly one group, and name only stories that exist', () => {
    const grouped = USE_CASE_GROUPS.flatMap((g) => g.slugs);
    expect([...grouped].sort()).toEqual(USE_CASES.map((u) => u.slug).sort());
  });
});
