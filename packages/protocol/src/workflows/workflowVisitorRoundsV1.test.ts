import { describe, expect, it } from 'vitest';
import { executeWorkflowVisitorPhaseV1 } from './workflowVisitorReleaseV1.js';

import {
    DeploymentVersionReadableItemV1Schema,
    type DeploymentVersionCountedResultV1,
    DeploymentVersionSaveInputV1Schema,
    DeploymentVersionStartInputV1Schema,
    DeploymentVersionStopInputV1Schema,
} from '../deployments/deploymentVersionsV1.js';
import {
    planWorkflowVisitorTimingV1,
    prepareWorkflowVisitorVersionSaveV1,
    prepareWorkflowVisitorStartV1,
    readWorkflowVisitorRoundV1,
    prepareWorkflowVisitorQuestionV1,
    projectWorkflowVisitorRoundV1,
    projectWorkflowVisitorTriesV1,
} from './workflowVisitorRoundsV1.js';

const day = 86_400_000;
const address = { kind: 'visitors', serverId: 'home', environmentId: 'site', key: 'signup' } as const;

describe('visitor round timing', () => {
    it('fits a reading at the outer end and refuses an earlier end or an inverted reading', () => {
        const draft = { roundDays: 2, readingAfterDays: 1, endsAtMs: 4 * day };
        expect(planWorkflowVisitorTimingV1(draft, day)).toEqual({
            ok: true, roundsThatFit: 1, newVisitorsUntilMs: 3 * day, resultOnMs: 4 * day, endsAtMs: 4 * day,
        });
        expect(planWorkflowVisitorTimingV1(draft, day + 1)).toMatchObject({
            ok: false, reason: 'first_round_after_end', roundsThatFit: 0,
        });
        expect(planWorkflowVisitorTimingV1({ ...draft, readingAfterDays: -1 }, day)).toMatchObject({
            ok: false, reason: 'reading_before_enrollment_end', roundsThatFit: 0,
        });
        expect(planWorkflowVisitorTimingV1(draft, 4 * day)).toMatchObject({
            ok: false, reason: 'end_in_past', roundsThatFit: 0,
        });
    });
});

describe('visitor branches go online hidden', () => {
    const row = DeploymentVersionReadableItemV1Schema.parse({
        environmentId: 'site', environmentName: 'Website', key: 'signup', production: true,
        mayChange: true, revision: 12, content: null, changedAtMs: day, lastAskedOnDay: null,
        serving: {
            test: null, originalVersionId: 'original', allowedOrigins: ['https://example.com'],
            versions: [{ id: 'original', value: { kind: 'branch', name: 'main' } }],
            rules: [{ id: 'ordinary', kind: 'everyone', off: false, versionId: 'original' }],
        },
    });
    const checked = [{ id: 'r1-a', branch: 'trial-a' }, { id: 'r1-b', branch: 'trial-b' }];

    it('passes one Plan 14 Save for both branches and leaves every existing destination alone', () => {
        const result = prepareWorkflowVisitorVersionSaveV1(address, row, checked);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.reason);
        expect(DeploymentVersionSaveInputV1Schema.parse(result.input)).toEqual({
            serverId: 'home', environmentId: 'site', key: 'signup', expectedRevision: 12,
            serving: {
                originalVersionId: 'original', allowedOrigins: ['https://example.com'],
                rules: row.serving?.rules,
                versions: [
                    ...row.serving!.versions,
                    { id: 'r1-a', value: { kind: 'branch', name: 'trial-a' } },
                    { id: 'r1-b', value: { kind: 'branch', name: 'trial-b' } },
                ],
            },
        });
        expect(prepareWorkflowVisitorVersionSaveV1(address, row, [{ id: 'original', branch: 'trial-a' }]))
            .toEqual({ ok: false, reason: 'version_id_in_use' });
    });
});


describe('starting a published visitor round', () => {
    it.each(['person', 'results'] as const)('uses the post-Save revision with winner=%s', winner => {
        const saved = { environmentId: 'site', key: 'signup', revision: 13 };
        const timing = planWorkflowVisitorTimingV1({ roundDays: 2, readingAfterDays: 1, endsAtMs: 4 * day }, day);
        if (!timing.ok) throw new Error(timing.reason);
        const scope = winner === 'person' ? { participation: 10, groupIds: ['trade'] } : {};
        const plan = prepareWorkflowVisitorStartV1({
            address: { ...address, ...scope }, saved, timing, winner, ruleId: 'ordinary', baselineVersionId: 'original',
            versions: ['r1-a', 'r1-b'], shares: [50, 25, 25],
            comparison: {
                goal: { id: 'goal', unit: 'rate', direction: 'higher', kind: 'rate', windowMs: day,
                    step: { event: 'signup' } },
                furtherGoals: [], limits: [],
            },
        });
        expect(plan.ok).toBe(true);
        if (!plan.ok) throw new Error(plan.reason);
        expect(DeploymentVersionStartInputV1Schema.parse(plan.start)).toMatchObject({
            expectedRevision: 13, newVisitorsUntilMs: 3 * day, resultOnMs: 4 * day, endsAtMs: 4 * day, ...scope,
            shares: [
                { versionId: 'original', percent: 50 },
                { versionId: 'r1-a', percent: 25 },
                { versionId: 'r1-b', percent: 25 },
            ],
            counted: { kind: 'hosted', decision: winner === 'person' ? 'manual' : 'automatic' },
        });
        if (winner === 'results') {
            expect(plan.start).not.toHaveProperty('participation');
            expect(plan.start).not.toHaveProperty('groupIds');
        }
        expect(DeploymentVersionStopInputV1Schema.parse(plan.stop)).toEqual({
            serverId: 'home', environmentId: 'site', key: 'signup', expectedRevision: 13, allocationRevision: 14,
        });
    });
});


describe('reading and asking about a visitor round', () => {
    const split = { ...address, testId: 'test-1', round: 2, allocationRevision: 15 };
    const prior: DeploymentVersionCountedResultV1 = {
        choice: { kind: 'ask' },
        result: {
            testId: split.testId, round: 1, allocationRevision: 14, readAt: 2 * day,
            case: 'too-few', keepVersion: null, qualifyingVersions: [], gaps: [], versions: [],
            arrival: [], display: [], goals: [], limits: [], cohorts: [],
        },
    };
    const current = { ...prior, result: { ...prior.result, round: 2, allocationRevision: 15, case: 'one-winner' as const,
        keepVersion: 'r2-b', qualifyingVersions: ['r2-b'] } };

    const listed = DeploymentVersionReadableItemV1Schema.parse({
        environmentId: 'site', environmentName: 'Website', key: 'signup', production: true,
        mayChange: true, revision: 15, content: null, changedAtMs: day, lastAskedOnDay: null,
        serving: {
            originalVersionId: 'original', allowedOrigins: [],
            versions: [{ id: 'original', value: { kind: 'branch', name: 'main' } }],
            rules: [{ id: 'ordinary', kind: 'everyone', off: false, versionId: 'original' }],
            test: {
                id: split.testId, ruleId: 'ordinary', round: 2, allocationRevision: 15, state: 'running',
                startedAtMs: day, newVisitorsUntilMs: 2 * day, resultOnMs: 3 * day, endsAtMs: 4 * day,
                endedAtMs: null, keptVersionId: null,
                shares: [{ versionId: 'original', percent: 50 }, { versionId: 'r2-b', percent: 50 }],
            },
        },
    });
    it('makes a fresh exact List read due while pending and stops scheduling reads at the outer end', async () => {
        const input = {
            phase: 'visitor_read' as const, address, started: { ...split, key: address.key, revision: 15 },
            list: { items: [{ ...listed, countedResults: [prior], countedClosePending: true as const }] },
            baselineVersionId: 'original', endsAtMs: 4 * day,
            comparison: { goal: { id: 'signup', unit: 'rate', direction: 'higher' as const, kind: 'rate' as const, windowMs: day, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
        };
        await expect(executeWorkflowVisitorPhaseV1({ ...input, list: { items: [...input.list.items] } }, { nowMs: 3 * day, runId: 'run' }))
            .resolves.toMatchObject({ state: 'pending', retryAt: new Date(3 * day + 30_000).toISOString() });
        await expect(executeWorkflowVisitorPhaseV1({ ...input, list: { items: [...input.list.items] } }, { nowMs: 4 * day, runId: 'run' }))
            .resolves.not.toHaveProperty('retryAt');
    });

    it('parks for the same allocation even if an earlier round is readable', () => {
        expect(readWorkflowVisitorRoundV1(split, { ...listed, countedResults: [prior], countedClosePending: true }))
            .toEqual({ stage: 'reading', state: 'pending' });
        expect(readWorkflowVisitorRoundV1(split, { ...listed, countedResults: [prior], countedCloseRefusal: 'analytics_store_unavailable' }))
            .toEqual({ stage: 'reading', state: 'refused', readingRefusal: 'analytics_store_unavailable' });
        expect(readWorkflowVisitorRoundV1(split, { ...listed, countedResults: [prior, current] }))
            .toEqual({ stage: 'reading', state: 'settled', reading: current, revision: 15 });
    });

    it('projects both shown versions from the exact stored reading without declaring an unconfirmed Keep', () => {
        const estimates = [
            { version: 'original', n: 300, value: 0.08, range: null },
            { version: 'r2-b', n: 150, value: 0.12, range: { lower: 0.1, upper: 0.14 } },
            { version: 'r2-a', n: 140, value: 0.11, range: null },
        ];
        const result = {
            ...current.result, case: 'several-winners' as const, qualifyingVersions: ['r2-b', 'r2-a'],
            versions: estimates.map(({ version, n }) => ({ version, assigned: n + 4, displayed: n, couldntShow: 4, unreported: 0 })),
            goals: [{ id: 'signup', unit: 'rate', direction: 'higher' as const, purpose: 'main' as const, versions: estimates, contrasts: [] }],
            limits: [{
                id: 'available', unit: 'rate', direction: 'higher' as const, permittedWorsening: 0.02,
                versions: [{ version: 'r2-b', n: 145, value: 0.99, range: null }],
                contrasts: [{ version: 'r2-b', difference: 0.01, range: null, judgment: 'within' as const }],
            }],
        };
        const comparison = { limits: [{ measure: { id: 'available' }, name: 'Checkout still works' }] };
        expect(projectWorkflowVisitorTriesV1(split, { ...listed, countedResults: [prior] }, 'original', comparison)).toEqual([]);
        const matching = { ...listed, countedResults: [prior, { ...current, result }] };
        expect(projectWorkflowVisitorTriesV1(split, matching, 'original', comparison)).toEqual([
            { round: 2, versionId: 'r2-b', split, value: 0.12, baseValue: 0.08, assigned: 154, baseAssigned: 304,
                range: [0.1, 0.14], confirmed: null, limits: [{ id: 'available', name: 'Checkout still works', judgment: 'within', n: 145 }] },
            { round: 2, versionId: 'r2-a', split, value: 0.11, baseValue: 0.08, assigned: 144, baseAssigned: 304,
                range: null, outcome: 'better_not_best', confirmed: null, limits: [] },
        ]);
        const kept = { ...matching, countedResults: [{ result, choice: { kind: 'keep' as const, versionId: 'r2-b' } }] };
        expect(projectWorkflowVisitorTriesV1(split, kept, 'original', comparison)[0]?.outcome).toBe('kept');
        for (const [verdict, outcome] of [['too-close', 'too_close'], ['too-few', 'too_few']] as const) {
            const row = { ...matching, countedResults: [{ ...current, result: { ...result, case: verdict, keepVersion: null, qualifyingVersions: [] } }] };
            expect(projectWorkflowVisitorTriesV1(split, row, 'original', comparison).map(row => row.outcome)).toEqual([outcome, outcome]);
        }
    });

    it('names the person’s limits and records what happened to each non-qualifying version', () => {
        const result = {
            ...current.result,
            versions: ['original', 'r2-b', 'r2-broke', 'r2-lost'].map(version =>
                ({ version, assigned: 100, displayed: 100, couldntShow: 0, unreported: 0 })),
            limits: [{
                id: 'limit:0', unit: 'rate', direction: 'higher' as const, permittedWorsening: 0.02,
                versions: [{ version: 'r2-broke', n: 91, value: 0.8, range: null }],
                contrasts: [{ version: 'r2-broke', difference: -0.15, range: null, judgment: 'worse' as const }],
            }],
        };
        const matching = { ...listed, countedResults: [{ ...current, result }] };
        const comparison = { limits: [{ measure: { id: 'limit:0' }, name: 'Checkout still works' }] };
        expect(projectWorkflowVisitorTriesV1(split, matching, 'original', comparison)).toEqual([
            expect.not.objectContaining({ outcome: expect.anything() }),
            expect.objectContaining({ versionId: 'r2-broke', outcome: 'broke',
                limits: [{ id: 'limit:0', name: 'Checkout still works', judgment: 'worse', n: 91 }] }),
            expect.objectContaining({ versionId: 'r2-lost', outcome: 'worse' }),
        ]);
    });

    it('uses the acknowledged split dates and records ideas with only the evidence the Run has', () => {
        const ideas = [
            { versionId: 'r2-b' },
            { versionId: 'r2-a', fate: 'lost', picture: { uri: 'https://example.com/preview.png' } },
            { versionId: 'r2-c', fate: 'broken' },
        ] as const;
        const view = projectWorkflowVisitorRoundV1(split, listed, ideas, 2 * day);
        expect(view).toMatchObject({
            stage: 'visitors', enrollmentStartsAtMs: day, newVisitorsUntilMs: 2 * day, resultOnMs: 3 * day,
            bestVersionId: 'original', shown: ['r2-b'], shares: [50, 50],
            ideas: [{ versionId: 'r2-b', fate: 'shown' }, ideas[1], ideas[2]],
        });
        expect(view?.ideas[0]).not.toHaveProperty('picture');
        expect(projectWorkflowVisitorRoundV1(split, listed, ideas, 3 * day)?.stage).toBe('reading');
        expect(projectWorkflowVisitorRoundV1({ ...split, allocationRevision: 14 }, listed, ideas, day)).toBeNull();
    });

    it.each([
        ['person', 'ask', ['winner', 'next_round'], ['go_back', 'keep', 'keep_and_show']],
        ['person', 'continue', ['winner'], ['go_back', 'keep']],
        ['results', 'ask', ['next_round'], ['not_now', 'show']],
        ['results', 'continue', [], []],
    ] as const)('projects one question for %s / %s after the next branches are ready', (winner, nextRound, asks, choices) => {
        const question = prepareWorkflowVisitorQuestionV1({
            askWinner: winner === 'person', nextRound, favouredVersionId: 'r2-b', nextVersionIds: ['r3-a', 'r3-b'],
            nextResultOnMs: 7 * day, answerUntilMs: 8 * day,
        });
        expect(question?.asks ?? []).toEqual(asks);
        expect(question?.choices.map(choice => choice.id) ?? []).toEqual(choices);
        if (question && asks.some(ask => ask === 'next_round')) {
            expect(question.nextVersionIds).toEqual(['r3-a', 'r3-b']);
        }
    });
});
