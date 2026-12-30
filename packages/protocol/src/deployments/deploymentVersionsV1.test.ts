import { expect, it } from 'vitest';
import { decideDeploymentVersionV1, projectDeploymentVersionAudiencesV1, type DeploymentVersionServingV1 } from './deploymentVersionsV1.js';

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
