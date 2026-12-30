import { describe, expect, it } from 'vitest';

import { USE_CASES, USE_CASE_GROUPS } from './useCases';

describe('the /use-cases groups', () => {
  it('place every story in exactly one group, and name only stories that exist', () => {
    const grouped = USE_CASE_GROUPS.flatMap((g) => g.slugs);
    expect([...grouped].sort()).toEqual(USE_CASES.map((u) => u.slug).sort());
  });
});

describe('what else after a story', () => {
  it('leads only to use cases that exist, each once, and never back to its own page', () => {
    const slugs = new Set(USE_CASES.map((u) => u.slug));
    for (const uc of USE_CASES) {
      const to = (uc.more?.items ?? []).map((i) => i.href).filter((href) => href.startsWith('/use-cases/')).map((href) => href.slice('/use-cases/'.length));
      expect(to.filter((slug) => !slugs.has(slug) || slug === uc.slug), uc.slug).toEqual([]);
      expect(new Set(to).size, uc.slug).toBe(to.length);
    }
  });
});
