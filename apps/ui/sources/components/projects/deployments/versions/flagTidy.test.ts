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
    it('offers removal when no app has asked for 30 days', () => {
        expect(flagTidy(flag(40, { lastAskedOnDay: '2026-04-01' }), NOW, true)).toBe('removable');
        expect(flagTidy(flag(40, { lastAskedOnDay: '2026-04-01' }, { lastAskedOnDay: '2026-05-13' }), NOW, true)).toBeNull();
    });
    it('asks about a flag nobody changed for 90 days', () => {
        expect(flagTidy(flag(89, {}), NOW, true)).toBeNull();
        expect(flagTidy(flag(90, {}), NOW, true)).toBe('unchanged');
    });
    it('suggests nothing while an Environment is not known or was never asked', () => {
        expect(flagTidy(flag(120, { oneVersionId: 'a' }), NOW, false)).toBeNull();
        expect(flagTidy(flag(120, { oneVersionId: 'a' }, { oneVersionId: 'a', lastAskedOnDay: null }), NOW, true)).toBeNull();
    });
    it('leaves a flag alone while a test holds it or when somebody keeps it on purpose', () => {
        expect(flagTidy(flag(120, { oneVersionId: 'a', keptOnPurpose: true }), NOW, true)).toBeNull();
        expect(flagTidy(flag(120, { test: createVisitorTest('running') }), NOW, true)).toBeNull();
        expect(flagTidy(flag(120, { oneVersionId: 'original', test: createVisitorTest('decide') }), NOW, true)).toBeNull();
    });
});
