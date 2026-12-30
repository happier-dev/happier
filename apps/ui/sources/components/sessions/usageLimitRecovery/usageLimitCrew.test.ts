import { describe, expect, it } from 'vitest';

import { FIXTURE_NOW, FIXTURE_RESET_AT, stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';

import { buildUsageLimitWayPictures } from './usageLimitCrew';

const { projection } = stayInChargeWorkSources({ limited: true });
const build = (resetAtMs: number | null) => buildUsageLimitWayPictures({ projection, leadAgentId: 'claude', nowMs: FIXTURE_NOW, resetAtMs });
const kinds = (picture: ReturnType<typeof build>['wait']) => picture.lines.map(line => `${line.title}: ${line.segments.map(segment => segment.kind).join(' ')}`);

describe('buildUsageLimitWayPictures', () => {
    it('holds only the limited ones until the reset when the person waits', () => {
        const { another, wait } = build(FIXTURE_RESET_AT);
        expect(kinds(wait)).toEqual([
            'Claude: done still goes_on', 'Page: done still goes_on', 'Checkout: done still goes_on',
            'Email: done goes_on', 'Codes: done goes_on', 'Tests: done goes_on',
        ]);
        expect(another.lines.every(line => line.segments.every(segment => segment.kind !== 'still'))).toBe(true);
        expect(wait.marks.map(mark => mark.key)).toEqual(['now', 'reset']);
    });

    it('promises no going on when the provider gives no reset time', () => {
        const { wait } = build(null);
        expect(kinds(wait)[0]).toBe('Claude: done still');
        expect(wait.marks.map(mark => mark.key)).toEqual(['now']);
    });
});
