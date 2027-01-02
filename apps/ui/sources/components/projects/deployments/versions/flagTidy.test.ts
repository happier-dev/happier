import { describe, expect, it } from 'vitest';

import { createVisitorTest, createVisitorVersion, VISITOR_VERSIONS_NOW as NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { flagTidy } from './flagTidy';

const DAY = 86_400_000;
const flag = (days: number, ...environments: readonly Partial<DeploymentVersionView>[]) =>
    ({ environments: environments.map((version) => createVisitorVersion({ publishedAtMs: NOW - days * DAY, ...version })) });

describe('which pile a flag is in', () => {
    it('offers removal once everybody everywhere has had the same version for 30 days', () => {
        expect(flagTidy(flag(29, { oneVersionId: 'a' }, { oneVersionId: 'a' }), NOW, true)).toBeNull();
        expect(flagTidy(flag(30, { oneVersionId: 'a' }, { oneVersionId: 'a' }), NOW, true)).toBe('removable');
        expect(flagTidy(flag(30, { oneVersionId: 'a' }, { oneVersionId: 'original' }), NOW, true)).toBeNull();
        expect(flagTidy(flag(30, { oneVersionId: 'a' }, { oneVersionId: 'a', publishedAtMs: NOW - DAY }), NOW, true)).toBeNull();
    });
    it('counts from the last publication, not from new private words', () => {
        expect(flagTidy(flag(30, { oneVersionId: 'a', changedAtMs: NOW }), NOW, true)).toBe('removable');
        expect(flagTidy(flag(30, { oneVersionId: 'a', publishedAtMs: null, changedAtMs: NOW - 99 * DAY }), NOW, true)).toBeNull();
    });
    it.each([[40, null], [90, 'unchanged']] as const)('leaves different versions in place at %s days even without recent requests', (days, pile) => {
        expect(flagTidy(flag(days, { oneVersionId: null, lastAskedOnDay: '2026-04-01' }), NOW, true)).toBe(pile);
    });
    it('asks about a flag nobody changed for 90 days', () => {
        expect(flagTidy(flag(89, {}), NOW, true)).toBeNull();
        expect(flagTidy(flag(90, {}), NOW, true)).toBe('unchanged');
    });
    it('suggests nothing when an Environment is missing from the reading', () => {
        expect(flagTidy(flag(120, { oneVersionId: 'a' }), NOW, false)).toBeNull();
    });
    it.each([[30, null], [89, null], [90, 'unchanged'], [120, 'unchanged']] as const)(
        'offers only Ask from 90 days when a published Environment has never been asked (%s days)',
        (days, pile) => {
            const change = flag(days, { oneVersionId: 'a', lastAskedOnDay: '2026-04-01' }, { oneVersionId: 'a', lastAskedOnDay: null });
            expect(flagTidy(change, NOW, true)).toBe(pile);
        },
    );
    it('leaves a flag alone while a test holds it or when somebody keeps it on purpose', () => {
        expect(flagTidy(flag(120, { oneVersionId: 'a', keptOnPurpose: true }), NOW, true)).toBeNull();
        expect(flagTidy(flag(120, { test: createVisitorTest('running') }), NOW, true)).toBeNull();
        expect(flagTidy(flag(120, { oneVersionId: 'original', test: createVisitorTest('decide') }), NOW, true)).toBeNull();
    });
});
