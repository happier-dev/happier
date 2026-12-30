import type { DeploymentVersionRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { describe, expect, it } from 'vitest';

import { createVisitorTest, createVisitorVersion, VISITOR_VERSIONS_NOW as NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import { servedChangeId } from './servedChange';
import { shareDuringTest, widestRule } from './testAudienceShare';
import { testNow } from './testNow';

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
});

describe('the version a flag gives out', () => {
    const given = (rules: Parameters<typeof servedChangeId>[0]['rules']) => servedChangeId({ ...createVisitorVersion().serving, versions, rules });
    it('is the one of the widest rule, not the first in the list', () => {
        expect(given([group, ten, everybody])).toBe('b');
        expect(given([group, everybody])).toBe('c');
        expect(given([everybody])).toBe('a');
    });
});
