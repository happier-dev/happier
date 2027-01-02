import { expect, it } from 'vitest';
import { DeploymentVersionSaveActionInputV1Schema, DeploymentVersionSaveInputV1Schema, decideDeploymentVersionV1, projectDeploymentVersionAudiencesV1, resolveDeploymentVersionTestFallbackV1, resolveDeploymentVersionTestRuleV1, type DeploymentVersionServingV1 } from './deploymentVersionsV1.js';

it('accepts one exact Domain or deployment reference per origin in the Action and Home request', () => {
    const input = { serverId: 'home', environmentId: 'environment', key: 'page', expectedRevision: null, keepOnPurpose: true };
    const origin = 'https://shop.vercel.app';
    for (const schema of [DeploymentVersionSaveActionInputV1Schema, DeploymentVersionSaveInputV1Schema]) {
        for (const reference of [{ domainId: 'domain' }, { deploymentId: 'release' }]) {
            const originDomains = [{ origin, ...reference }];
            expect(schema.parse({ ...input, originDomains }).originDomains).toEqual(originDomains);
        }
        expect(schema.safeParse({ ...input, originDomains: [{ origin, domainId: 'domain', deploymentId: 'release' }] }).success).toBe(false);
    }
});

it('keeps admitted visitors until the result date, then serves the original if no version was kept', () => {
    const serving: DeploymentVersionServingV1 = {
        versions: [
            { id: 'a', value: { kind: 'text', text: 'Original' } },
            { id: 'b', value: { kind: 'text', text: 'Changed' } },
        ],
        originalVersionId: 'a', allowedOrigins: [],
        rules: [{ id: 'landing', kind: 'everyone', off: false, versionId: 'b' }],
        test: {
            id: 'test-1', ruleId: 'landing', round: 1, allocationRevision: 2, startedAtMs: 1,
            shares: [{ versionId: 'b', percent: 100 }], newVisitorsUntilMs: 10, resultOnMs: 20,
            state: 'running', endedAtMs: null, keptVersionId: null,
        },
    };
    const row = { serving, key: 'signup-page', revision: 2 };
    const admitted = { path: '/', consent: 'allowed' as const, visitorId: 'returning', pins: [] };
    const first = decideDeploymentVersionV1(row, admitted, 5);
    expect(first?.assignment).toMatchObject({ round: 1, allocationRevision: 2 });
    if (!first?.assignment) throw new Error('Expected the visitor to receive a pin');
    const returning = { ...admitted, pins: [first.assignment] };
    expect(decideDeploymentVersionV1(row, returning, 10)).toMatchObject({ versionId: 'b', assignment: first.assignment });
    expect(decideDeploymentVersionV1(row, { ...admitted, visitorId: 'new' }, 10)).toMatchObject({ versionId: 'a' });
    const afterResult = decideDeploymentVersionV1(row, returning, 20);
    expect(afterResult).toMatchObject({ versionId: 'a' });
    expect(afterResult).not.toHaveProperty('assignment');
    const reweighted = { ...row, revision: 3, serving: { ...serving, test: {
        ...serving.test!, round: 2, allocationRevision: 3, startedAtMs: 8, newVisitorsUntilMs: 25, resultOnMs: 30,
        shares: [{ versionId: 'a', percent: 99 }, { versionId: 'b', percent: 1 }],
        reweightedFromAllocationRevision: 2,
    } } };
    const kept = decideDeploymentVersionV1(reweighted, returning, 21);
    expect(kept).toMatchObject({ versionId: 'b', retainedPin: { ...first.assignment, untilMs: 30 } });
    expect(kept).not.toHaveProperty('assignment');
    const withoutB = { ...reweighted, serving: { ...reweighted.serving, test: {
        ...reweighted.serving.test, shares: [{ versionId: 'a', percent: 100 }],
    } } };
    expect(decideDeploymentVersionV1(withoutB, returning, 21)).toMatchObject({ versionId: 'a', retainedPin: { versionId: 'b' } });
    expect(decideDeploymentVersionV1(reweighted, returning, 30)).not.toHaveProperty('retainedPin');
    const stopped = { ...row, serving: { ...serving, rules: serving.rules.map(rule => ({ ...rule, off: true })),
        test: { ...serving.test!, state: 'stopped' as const, endedAtMs: 8 } } };
    expect(decideDeploymentVersionV1(stopped, returning, 9)).toMatchObject({ key: row.key, revision: row.revision, versionId: 'a', reason: 'off' });
});

it.each([
    { reaches: 'some visitors', rule: { kind: 'share' as const, percent: 50 }, tested: ['new', 'today'], baseline: 'today' },
    { reaches: 'a group', rule: { kind: 'team' as const }, tested: ['today', 'new'], baseline: 'today' },
    { reaches: 'some visitors, without the original in the test', rule: { kind: 'share' as const, percent: 50 }, tested: ['new', 'other'], baseline: 'new' },
    { reaches: 'all visitors by share', rule: { kind: 'share' as const, percent: 100 }, tested: ['today', 'new'], baseline: 'new' },
    { reaches: 'everybody', rule: { kind: 'everyone' as const }, tested: ['today', 'new'], baseline: 'new' },
])('compares a test with $baseline when its rule reaches $reaches', ({ rule, tested, baseline }) => {
    const serving = { originalVersionId: 'today', rules: [{ id: 'rollout', versionId: 'new', off: false, ...rule }] };
    expect(resolveDeploymentVersionTestRuleV1(serving, 'rollout', tested.map(versionId => ({ versionId })))).toEqual({ ruleId: 'rollout', baselineVersionId: baseline });
});

it('counts only rules that serve a change, on or off', () => {
    const original: Pick<DeploymentVersionServingV1, 'originalVersionId' | 'rules'> = {
        originalVersionId: 'original',
        rules: [{ id: 'initial', kind: 'everyone', off: false, versionId: 'original' }],
    };
    const names = new Map<string, string>();
    expect(projectDeploymentVersionAudiencesV1(original, names)).toEqual({
        audience: { us: false, people: [], groups: [], share: 0 }, offFor: null,
    });
    const mixed: typeof original = { ...original, rules: [
        ...original.rules,
        { id: 'change', kind: 'share', percent: 40, off: false, versionId: 'new' },
        { id: 'disabled', kind: 'person', personIds: ['nora'], off: true, versionId: 'new' },
        { id: 'fallback', kind: 'everyone', off: true, versionId: 'original' },
    ] };
    expect(projectDeploymentVersionAudiencesV1(mixed, names)).toEqual({
        audience: { us: false, people: [], groups: [], share: 40 },
        offFor: { us: false, people: [{ id: 'nora', name: null }], groups: [], share: 0 },
    });
});

it('separates enrollment, reading and outer expiry for new and pinned visitors', () => {
    const test = {
        id: 'trial', ruleId: 'everyone', round: 1, allocationRevision: 2, startedAtMs: 1,
        shares: [{ versionId: 'a', percent: 0 }, { versionId: 'b', percent: 100 }],
        newVisitorsUntilMs: 10, resultOnMs: 20, endsAtMs: 30,
        state: 'running' as const, endedAtMs: null, keptVersionId: null,
    };
    const serving: DeploymentVersionServingV1 = {
        versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } }, { id: 'b', value: { kind: 'text', text: 'Alternate' } }],
        originalVersionId: 'a', allowedOrigins: [],
        rules: [{ id: 'everyone', kind: 'everyone', off: true, versionId: 'a' }],
        test,
    };
    const fresh = { path: '/', consent: 'allowed' as const, visitorId: 'visitor', pins: [] };
    const pin = { testId: test.id, visitorId: 'visitor', versionId: 'b', allocationRevision: 2, untilMs: 30, round: 1 };
    const returning = { ...fresh, pins: [pin] };
    const refused = { ...returning, consent: 'refused' as const };
    for (const [at, state, first, pinned] of [
        [9, 'running', 'b', 'b'],
        [10, 'running', 'a', 'b'],
        [20, 'running', 'a', 'b'],
        [20, 'finished', 'a', 'b'],
        [19, 'finished', 'a', 'b'],
        [30, 'finished', 'a', 'a'],
        [30, 'running', 'a', 'a'],
    ] as const) {
        const row = { serving: { ...serving, test: { ...test, state } }, key: 'trial', revision: 2 };
        expect.soft(decideDeploymentVersionV1(row, fresh, at)?.versionId).toBe(first);
        expect.soft(decideDeploymentVersionV1(row, returning, at)?.versionId).toBe(pinned);
        expect.soft(decideDeploymentVersionV1(row, refused, at)?.versionId).toBe('a');
        if (at === 9) expect.soft(decideDeploymentVersionV1(row, fresh, at)?.assignment?.untilMs).toBe(30);
        if (at === 20) {
            const answer = decideDeploymentVersionV1(row, returning, at);
            expect.soft(answer?.retainedPin).toEqual(pin);
            expect.soft(answer?.assignment).toBeUndefined();
        }
    }
});

it.each([
    { boundary: 'last day', nowMs: 10, consent: 'allowed', pinned: false },
    { boundary: 'paused enrollment', nowMs: 5, consent: 'allowed', pinned: false, enrollmentPaused: true as const },
    { boundary: 'result date with a losing pin', nowMs: 20, consent: 'allowed', pinned: true },
    { boundary: 'outer end with a losing pin', nowMs: 30, consent: 'allowed', pinned: true, endsAtMs: 30 },
    { boundary: 'reweight with no share left for the pinned version', nowMs: 5, consent: 'allowed', pinned: true, reweightedFromAllocationRevision: 2 },
] as const)('uses the kept version at $boundary', ({ nowMs, consent, pinned, ...timing }) => {
    const test = {
        id: 'test-1', ruleId: 'landing', round: 2, allocationRevision: 3, startedAtMs: 1,
        shares: [{ versionId: 'b', percent: 0 }, { versionId: 'c', percent: 100 }],
        newVisitorsUntilMs: 10, resultOnMs: 20, state: 'running' as const, endedAtMs: null, keptVersionId: null,
        ...timing,
    };
    const reweighted = 'reweightedFromAllocationRevision' in timing;
    if (reweighted) test.shares = [{ versionId: 'c', percent: 0 }, { versionId: 'a', percent: 100 }];
    const serving: DeploymentVersionServingV1 = {
        versions: ['a', 'b', 'c'].map(id => ({ id, value: { kind: 'text', text: id } })),
        originalVersionId: 'a', allowedOrigins: [],
        rules: [{ id: 'landing', kind: 'everyone', off: false, versionId: 'b' }], test,
    };
    const visitor = { path: '/', consent, visitorId: 'visitor', pins: pinned ? [{
        testId: test.id, visitorId: 'visitor', versionId: 'c',
        allocationRevision: reweighted ? 2 : 3, untilMs: 'endsAtMs' in timing ? timing.endsAtMs : 20,
    }] : [] };
    const row = { serving, key: 'signup-page', revision: 3 };
    expect(decideDeploymentVersionV1(row, visitor, nowMs))
        .toMatchObject({ versionId: 'a', reason: 'test' });
    expect(decideDeploymentVersionV1({ ...row, serving: { ...serving, test: { ...test, fallbackVersionId: 'b' } } }, visitor, nowMs))
        .toMatchObject({ versionId: 'b', reason: 'test' });
});

it.each([
    { limits: 'one group', scope: { groupIds: ['trade'] } },
    { limits: 'a share', scope: { participation: 10 } },
    { limits: 'nobody', scope: {} },
    { limits: 'nobody', scope: {}, state: 'finished' as const },
])('leaves a visitor without consent on the live version when the test leaves out $limits, also after its end', ({ scope, state = 'running' }) => {
    const row = { key: 'headline', revision: 3, serving: {
        originalVersionId: 'original', allowedOrigins: [],
        versions: ['original', 'live'].map(id => ({ id, value: { kind: 'text' as const, text: id } })),
        rules: [{ id: 'all', kind: 'everyone' as const, versionId: 'live', off: false }],
        test: { id: 'test', ruleId: 'all', round: 1, allocationRevision: 3, state, startedAtMs: 0, endedAtMs: null, keptVersionId: null,
            newVisitorsUntilMs: 10, resultOnMs: 20, endsAtMs: 30, ...scope,
            shares: [{ versionId: 'original', percent: 50 }, { versionId: 'live', percent: 50 }] },
    } };
    for (const nowMs of [5, 20, 30]) {
        for (const consent of ['refused', 'unknown'] as const) {
            const answer = decideDeploymentVersionV1(row, { path: '/', consent, pins: [] }, nowMs);
            expect(answer).toMatchObject({ versionId: 'live', reason: 'everyone' });
            expect(answer).not.toHaveProperty('assignment');
        }
    }
});

it('resolves a fallback only for the kept, on version of the tested rule', () => {
    const serving: DeploymentVersionServingV1 = {
        versions: ['a', 'b', 'c'].map(id => ({ id, value: { kind: 'text', text: id } })),
        originalVersionId: 'a', allowedOrigins: [],
        rules: [{ id: 'landing', kind: 'everyone', off: false, versionId: 'b' }],
        test: {
            id: 'test-1', ruleId: 'landing', round: 1, allocationRevision: 2, startedAtMs: 1,
            shares: [{ versionId: 'a', percent: 0 }, { versionId: 'b', percent: 100 }],
            newVisitorsUntilMs: null, resultOnMs: null, state: 'kept', endedAtMs: 10, keptVersionId: 'b',
        },
    };
    expect(resolveDeploymentVersionTestFallbackV1(serving, 'landing')).toBe('b');
    expect(resolveDeploymentVersionTestFallbackV1({ ...serving, test: { ...serving.test!, state: 'running', keptVersionId: null } }, 'landing')).toBe('a');
    expect(resolveDeploymentVersionTestFallbackV1({ ...serving, rules: [{ ...serving.rules[0]!, off: true }] }, 'landing')).toBe('a');
    expect(resolveDeploymentVersionTestFallbackV1({ ...serving, rules: [{ ...serving.rules[0]!, versionId: 'c' }] }, 'landing')).toBe('a');
    expect(resolveDeploymentVersionTestFallbackV1({ ...serving, test: { ...serving.test!, state: 'stopped', keptVersionId: null, fallbackVersionId: 'b' } }, 'landing')).toBe('b');
});

it('checks device, source and campaign individually before assigning or retaining a pin', () => {
    const base = {
        versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } }, { id: 'b', value: { kind: 'text', text: 'Alternate' } }],
        originalVersionId: 'a', allowedOrigins: [],
        rules: [{ id: 'everyone', kind: 'everyone', versionId: 'a', off: false }],
        test: null,
    } satisfies DeploymentVersionServingV1;
    const visitor = { path: '/', consent: 'allowed', visitorId: 'one', pins: [],
        facts: { device: 'phones', source: 'newsletter', campaign: 'launch' } } as const;
    for (const visitors of [{ device: 'phones' }, { source: 'newsletter' }, { campaign: 'launch' }] as const) {
        const serving = { ...base, test: {
            id: 'trial', ruleId: 'everyone', round: 1, allocationRevision: 2, startedAtMs: 1,
            shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
            newVisitorsUntilMs: 10, resultOnMs: 20, state: 'running' as const, endedAtMs: null, keptVersionId: null, visitors,
        } };
        const row = { serving, key: 'trial', revision: 2 };
        const admitted = { ...visitor, pins: [] };
        const first = decideDeploymentVersionV1(row, admitted, 5);
        expect(first?.assignment).toBeDefined();
        const { facts: _facts, ...missing } = admitted;
        const outside = { ...missing, pins: [first!.assignment!] };
        expect(decideDeploymentVersionV1(row, outside, 6)).toMatchObject({ versionId: 'a' });
        expect(decideDeploymentVersionV1(row, outside, 6)).not.toHaveProperty('assignment');
        expect(decideDeploymentVersionV1(row, outside, 6)).not.toHaveProperty('retainedPin');
    }
});
