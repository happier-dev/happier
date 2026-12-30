import { describe, expect, it } from 'vitest';

import { versionForEverybody } from './versionForEverybody';

type Serving = Parameters<typeof versionForEverybody>[0];
const serving = (rules: Serving['rules'], test: Serving['test'] = null): Serving => ({ rules, originalVersionId: 'original', test });
const everyone = (versionId: string, off = false) => ({ id: `everyone-${versionId}`, versionId, off, kind: 'everyone' as const });
const trade = (versionId: string, off = false) => ({ id: `trade-${versionId}`, versionId, off, kind: 'group' as const, groupIds: ['trade'] });

describe('the one version everybody gets', () => {
    it('is the original without a rule, or when every rule is off', () => {
        expect(versionForEverybody(serving([]))).toBe('original');
        expect(versionForEverybody(serving([everyone('a', true)]))).toBe('original');
    });
    it('is the version of the rule for everybody when no other rule says otherwise', () => {
        expect(versionForEverybody(serving([trade('a'), everyone('a')]))).toBe('a');
        expect(versionForEverybody(serving([trade('b'), everyone('a')]))).toBeNull();
        expect(versionForEverybody(serving([trade('a', true), everyone('a')]))).toBeNull();
    });
    it('is unknown while only some get it', () => {
        expect(versionForEverybody(serving([trade('a')]))).toBeNull();
        expect(versionForEverybody(serving([{ id: 'half', versionId: 'a', off: false, kind: 'share', percent: 50 }]))).toBeNull();
    });
});
