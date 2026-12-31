import { decideDeploymentVersionV1, type DeploymentVersionRuleV1, type DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { describe, expect, it } from 'vitest';

import { createVisitorTest, createVisitorVersion, VISITOR_VERSIONS_NOW as NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import { t } from '@/text';

import { servedChangeId } from './servedChange';
import { shareDuringTest, widestRule } from './testAudienceShare';
import { testNow, testProgressWords, versionNow } from './testNow';
import { audienceWords, versionTestHolds } from './versionWords';

const everybody = { id: 'all', kind: 'everyone', versionId: 'original', off: false } as const;
const ten = { id: 'ten', kind: 'share', versionId: 'b', off: false, percent: 10 } as const;
const group = { id: 'trade', kind: 'group' as const, versionId: 'c', off: false, groupIds: ['trade'] } satisfies DeploymentVersionRuleV1;
const versions = ['original', 'a', 'b', 'c'].map((id) => ({ id, value: { kind: 'text', text: id } as const }));

describe('a test and its dates', () => {
    it('stops taking new visitors on the first date and waits for a choice on the second', () => {
        const test = { ...createVisitorTest('running'), newVisitorsUntilMs: NOW, resultOnMs: NOW + 1 };
        expect(testNow(test, NOW - 1).state).toBe('running');
        expect(testNow(test, NOW).state).toBe('lastVisitors');
        expect(testNow(test, NOW + 1).state).toBe('decide');
        expect(testNow({ ...test, state: 'stopped' }, NOW + 1).state).toBe('stopped');
    });

    it('is only planned before its first day, and leaves the flag to whoever has it now', () => {
        const test = { ...createVisitorTest('running'), startedAtMs: NOW + 1, newVisitorsUntilMs: NOW + 2, resultOnMs: NOW + 3 };
        const version = createVisitorVersion({ audience: { us: false, share: 100, people: [], groups: [] }, test });
        const before = versionNow(version, NOW), begun = versionNow(version, NOW + 1);
        expect(before.test?.state).toBe('planned');
        expect(testNow({ ...test, state: 'stopped' }, NOW).state).toBe('stopped');
        // The Home still refuses another audience, so the flag stays held.
        expect(versionTestHolds(before)).toBe(true);
        expect(audienceWords(before)).toBe(t('visitorVersions.everybody'));
        expect(begun.test?.state).toBe('running');
        expect(audienceWords(begun)).toBe(t('visitorVersions.inTest'));
        expect(testProgressWords(begun.test!, version.serving, NOW + 1, true)).toBe(t('visitorVersions.justStarted'));
    });
});

describe('the rule a test runs on', () => {
    it('is the widest one until somebody chooses', () => {
        expect(widestRule([group, ten, everybody])).toBe(everybody);
        expect(widestRule([group, ten])).toBe(ten);
        expect(widestRule([group])).toBe(group);
        expect(widestRule([])).toBeNull();
    });
    it('adds the share outside the tested rule to those who get a new version', () => {
        const serving = { rules: [group, ten, everybody], originalVersionId: 'original' };
        expect(shareDuringTest(serving, 'all', 50, undefined)).toBe(55);
        expect(shareDuringTest(serving, 'ten', 50, undefined)).toBe(5);
        expect(shareDuringTest(serving, 'trade', 50, undefined)).toBeNull();
        expect(shareDuringTest({ ...serving, rules: [{ ...ten, off: true }, everybody] }, 'all', 50, undefined)).toBe(45);
    });
    it.each([
        { name: 'everybody gets the original', rules: [everybody], tested: 'all', expected: 5, full: 50 },
        { name: 'everybody gets the new version', rules: [{ ...everybody, versionId: 'b' }], tested: 'all', expected: 95, full: 50 },
        { name: 'the flag is off', rules: [{ ...everybody, versionId: 'b', off: true }], tested: 'all', expected: 5, full: 50 },
        { name: 'a continued share', rules: [ten, everybody], tested: 'all', continued: ten.id, expected: 14, full: 50 },
        { name: 'the tested share gives out the new version', rules: [ten, everybody], tested: ten.id, expected: 10, full: 5 },
    ])('estimates what Home serves when $name', ({ rules, tested, continued, expected, full }) => {
        const test = {
            id: 'preview', ruleId: tested, state: 'running' as const, round: 1, allocationRevision: 1,
            startedAtMs: NOW - 1, newVisitorsUntilMs: null, resultOnMs: null, endedAtMs: null, keptVersionId: null,
            shares: [{ versionId: 'original', percent: 50 }, { versionId: 'b', percent: 50 }],
            continuedShareRuleId: continued,
        };
        const serving: DeploymentVersionServingV1 = {
            ...createVisitorVersion().serving, originalVersionId: 'original', versions, rules, test,
        };
        for (const [participation, want] of [[10, expected], [100, full]] as const) {
            const row = { key: 'preview', revision: 1, serving: {
                ...serving, test: { ...test, ...(participation < 100 ? { participation } : {}) },
            } };
            const sampleSize = 10_000;
            let withNewVersion = 0;
            for (let index = 0; index < sampleSize; index += 1) {
                const answer = decideDeploymentVersionV1(row, {
                    path: '/', consent: 'allowed', visitorId: `visitor-${index}`, pins: [],
                }, NOW);
                if (answer?.versionId === 'b') withNewVersion += 1;
            }
            const preview = shareDuringTest(serving, tested, 50, continued, participation);
            expect.soft(preview).toBe(want);
            expect.soft(Math.abs(preview! - 100 * withNewVersion / sampleSize)).toBeLessThan(2);
        }
    });
});

describe('the version a flag gives out', () => {
    const given = (rules: Parameters<typeof servedChangeId>[0]['rules']) => servedChangeId({ ...createVisitorVersion().serving, versions, rules });
    it('is the one of the widest rule, not the first in the list', () => {
        expect(given([group, ten, everybody])).toBe('b');
        expect(given([group, everybody])).toBe('c');
        expect(given([everybody])).toBe('a');
    });

    it('stays the same one after it was turned off, not the first ever made', () => {
        expect(given([{ ...everybody, versionId: 'c', off: true }])).toBe('c');
        expect(given([ten, { ...everybody, versionId: 'c', off: true }])).toBe('b');
    });
});
