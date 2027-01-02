import type { DeploymentVersionRuleV1 } from '@happier-dev/protocol';
import { expect, it } from 'vitest';

import { audienceWords, offForWords, ruleWords, testTakingPartWords } from './versionWords';
import { createVisitorTest, createVisitorVersion } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

const a = { id: 'a', name: 'Group A' }, b = { id: 'b', name: 'Group B' };
const groups = [a, b];
const target = { id: 'kept', versionId: 'a', off: false } as const;
const inA = { groupIds: [a.id] }, phones = { visitors: { device: 'phones' as const } }, spring = { visitors: { campaign: 'spring' } };
const none = { us: false, people: [], groups: [], share: 0 };

it.each<[string, DeploymentVersionRuleV1]>([
    ['phones in Group A', { ...target, kind: 'group', groupIds: [a.id], within: { scopes: [phones] } }],
    ['phones in Group A', { ...target, kind: 'visitors', visitors: phones.visitors, within: { scopes: [inA] } }],
    ['phones in Group A who came from the campaign spring', { ...target, kind: 'everyone', within: { scopes: [spring, inA, phones] } }],
    ['35 of every 100 in Group A', { ...target, kind: 'share', percent: 35, within: { scopes: [inA] } }],
    ['people in Group A', { ...target, kind: 'share', percent: 100, within: { scopes: [inA] } }],
    ['35 of every 100 on phones', { ...target, kind: 'share', percent: 35, within: { scopes: [phones] } }],
    ['people in Group A who also belong to Group B', { ...target, kind: 'group', groupIds: [a.id], within: { scopes: [{ groupIds: [b.id] }] } }],
    ['people on phones who came from google', { ...target, kind: 'visitors', visitors: { source: 'google' }, within: { scopes: [phones] } }],
])('says %s as one phrase, in the audience and where it is off', (phrase, rule) => {
    const audience = { ...none, restricted: [{ rule, groups }] };
    const version = createVisitorVersion({ audience });
    expect(ruleWords(rule, version)).toBe(phrase);
    expect(audienceWords(version)).toBe(phrase.charAt(0).toUpperCase() + phrase.slice(1));
    expect(offForWords({ ...version, audience: none, offFor: audience })).toBe(phrase);
});

it('says who takes part when the test has a condition beside the rule', () => {
    const version = createVisitorVersion({ audience: { ...none, groups: [a] }, test: { ...createVisitorTest('running'), visitors: phones.visitors } });
    const test = { id: 'test', ruleId: 'group', round: 1, allocationRevision: 1, state: 'running' as const, startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null, endedAtMs: null, keptVersionId: null, shares: [] };
    expect(testTakingPartWords({ ...version, serving: { ...version.serving, test } })).toBe('Only phones in Group A take part.');
});
