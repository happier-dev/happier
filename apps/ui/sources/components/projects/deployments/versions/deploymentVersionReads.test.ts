import { createDeploymentReadControllerV1, type DeploymentReadTransportV1 } from '@happier-dev/deployments';
import type { DeploymentVersionServingV1 } from '@happier-dev/protocol';
import { projectDeploymentVersionReadRow } from './deploymentVersionReadRow';
import { bindDeploymentVersionComparisonV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { t } from '@/text';
import { readDeploymentHomeWake } from '../deploymentHomeWake';
import { settleDeploymentVersionActionResult } from './deploymentVersionActionResult';
import type { DeploymentVersionView } from './deploymentVersionViews';
import { measureOf, testAnswer, type TestComparison } from './testReading';

const scope = { serverId: 'home', accountId: 'owner', projectSourceId: 'source' };
const shown = { mounted: true, visible: true, focused: true };
const hidden = { ...shown, visible: false };

function row(environmentId: string, key: string, revision = 1) {
    const environment: DeploymentVersionView = {
        key, environmentId, environmentName: environmentId, production: environmentId === 'production', revision,
        off: false, choices: [], audience: { us: false, people: [], groups: [], share: 100 }, offFor: null, test: null, changedAtMs: revision,
        lastAskedOnDay: null, askedBy: [], mayChange: true, changedByName: null, keptOnPurpose: false, oneVersionId: null, publishedAtMs: null,
        serving: { originalVersionId: 'original', versions: [], rules: [], allowedOrigins: [], test: null },
    };
    return { title: key, sentence: null, environment };
}

describe('the Deployment Changes page', () => {
    it('projects active and disabled audiences separately while keeping the running test', () => {
        const test = {
            id: 'release-test', ruleId: 'offline', startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null,
            allocationRevision: 2, round: 1, state: 'running', endedAtMs: null, keptVersionId: null,
            shares: [{ versionId: 'original', percent: 30 }, { versionId: 'new', percent: 70 }],
        } satisfies NonNullable<DeploymentVersionServingV1['test']>;
        const serving: DeploymentVersionServingV1 = {
            originalVersionId: 'original', allowedOrigins: [], test,
            versions: [
                { id: 'original', value: { kind: 'number', number: 10 } },
                { id: 'new', value: { kind: 'number', number: 20 } },
            ],
            rules: [
                { id: 'offline', kind: 'person', off: true, versionId: 'new', personIds: ['p1'] },
                { id: 'active', kind: 'share', off: false, versionId: 'new', percent: 35 },
            ],
        };
        const row = {
            mayChange: true as const, environmentId: 'production', environmentName: 'Production', production: true,
            key: 'pricing', revision: 3, serving, content: null, changedAtMs: 1, lastAskedOnDay: null,
        };
        expect(projectDeploymentVersionReadRow(row, serving, null).environment).toMatchObject({
            off: false, audience: { us: false, people: [], groups: [], share: 35 },
            offFor: { us: false, people: [{ id: 'p1', name: null }], groups: [], share: 0 }, test,
        });
        expect(projectDeploymentVersionReadRow(row, { ...serving, rules: [serving.rules[0]] }, null).environment)
            .toMatchObject({ off: true, audience: { us: false, people: [], groups: [], share: 0 }, test });
        expect(projectDeploymentVersionReadRow(row, { ...serving, rules: [serving.rules[1]] }, null).environment.offFor)
            .toBeNull();
    });

    it.each(['running', 'kept'] as const)('shows the %s test with no enabled audience while all rules are off', state => {
        const test = {
            id: 'release-test', ruleId: 'everyone', startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null,
            allocationRevision: 2, round: 1, state, endedAtMs: state === 'kept' ? 3 : null,
            keptVersionId: state === 'kept' ? 'new' : null,
            shares: [{ versionId: 'original', percent: 30 }, { versionId: 'new', percent: 70 }],
        } satisfies NonNullable<DeploymentVersionServingV1['test']>;
        const serving: DeploymentVersionServingV1 = {
            originalVersionId: 'original', allowedOrigins: [], test,
            versions: [
                { id: 'original', value: { kind: 'number', number: 10 } },
                { id: 'new', value: { kind: 'number', number: 20 } },
            ],
            rules: [
                { id: 'person', kind: 'person', off: true, versionId: 'original', personIds: ['p1'] },
                { id: 'everyone', kind: 'everyone', off: true, versionId: state === 'kept' ? 'new' : 'original' },
            ],
        };
        const projected = projectDeploymentVersionReadRow({
            mayChange: true, environmentId: 'production', environmentName: 'Production', production: true,
            key: 'pricing', revision: 3, serving, content: null, changedAtMs: 1, lastAskedOnDay: null,
        }, serving, null);
        expect(projected.environment).toMatchObject({
            off: true, audience: { us: false, people: [], groups: [], share: 0 }, test,
        });
    });

    it('reads the admitted running comparison without private words and prefers the matching draft', () => {
        const test = {
            id: 'live-test', ruleId: 'everyone', startedAtMs: 1, newVisitorsUntilMs: 10, resultOnMs: 20,
            allocationRevision: 2, round: 1, state: 'running', endedAtMs: null, keptVersionId: null,
            shares: [{ versionId: 'original', percent: 50 }, { versionId: 'new', percent: 50 }],
        } satisfies NonNullable<DeploymentVersionServingV1['test']>;
        const serving: DeploymentVersionServingV1 = {
            ...row('production', 'pricing').environment.serving, test,
        };
        const comparison = {
            versions: [{ version: 'original', share: 5000, needed: 50 }, { version: 'new', share: 5000, needed: 50 }],
            goal: { id: 'goal', kind: 'rate', direction: 'higher', unit: 'rate', windowMs: 10,
                step: { event: 'signed-up' } } as const, furtherGoals: [], limits: [],
        };
        const countedPlan = { decision: 'manual' as const, comparison: bindDeploymentVersionComparisonV1(comparison, {
            testId: test.id, round: test.round, allocationRevision: test.allocationRevision, startedAtMs: test.startedAtMs,
            newVisitorsUntilMs: test.newVisitorsUntilMs, resultOnMs: test.resultOnMs,
        }) };
        const item = { mayChange: true as const, environmentId: 'production', environmentName: 'Production', production: true,
            key: 'pricing', revision: 2, serving, content: null, changedAtMs: 1, lastAskedOnDay: null, countedPlan };
        const plan = { decision: 'automatic' as const, comparison: { ...comparison, goal: {
            ...comparison.goal, step: { event: 'paid' },
        } }, allocationRevision: test.allocationRevision, measures: { goal: { kind: 'rate' as const, title: 'Private goal' } } };
        const draft = { title: null, sentence: null, choices: [], testReading: plan };
        for (const candidate of [null, { ...draft, testReading: { ...plan, allocationRevision: 1 } }]) {
            const { environment } = projectDeploymentVersionReadRow(item, serving, candidate);
            expect(environment.test?.reading).toEqual({ state: 'live', comparison: countedPlan.comparison,
                measures: { goal: { kind: 'rate', title: 'signed-up' } } });
            expect(environment.testReading).toMatchObject(countedPlan);
        }
        const { environment } = projectDeploymentVersionReadRow(item, serving, draft);
        expect(environment.testReading).toEqual(plan);
        expect(environment.test?.reading).toMatchObject({ state: 'live', comparison: { goal: plan.comparison.goal }, measures: plan.measures });
    });

    it('reopens counted rounds with safe saved operands or their matching private draft', () => {
        const test = {
            id: 'release-test', ruleId: 'everyone', startedAtMs: 21, newVisitorsUntilMs: 29, resultOnMs: 31,
            allocationRevision: 4, round: 3, state: 'finished', endedAtMs: 31, keptVersionId: null,
            shares: [{ versionId: 'original', percent: 30 }, { versionId: 'new', percent: 70 }],
        } satisfies NonNullable<DeploymentVersionServingV1['test']>;
        const serving: DeploymentVersionServingV1 = {
            originalVersionId: 'original', allowedOrigins: [], test,
            versions: [
                { id: 'original', value: { kind: 'number', number: 10 } },
                { id: 'new', value: { kind: 'number', number: 20 } },
            ],
            rules: [{ id: 'everyone', kind: 'everyone', off: true, versionId: 'original' }],
        };
        const goal = { id: 'goal', kind: 'rate', direction: 'higher', unit: 'rate', windowMs: 10, step: { event: 'signed-up' } } as const;
        const result = (round: number, assigned: number) => ({
            testId: test.id, round, allocationRevision: round + 1, readAt: 31, case: 'too-few' as const,
            keepVersion: null, qualifyingVersions: [], gaps: [], arrival: [], display: [], goals: [], limits: [], cohorts: [],
            versions: [{ version: 'original', assigned, displayed: assigned, couldntShow: 0, unreported: 0 }],
        });
        const comparison = {
            versions: [{ version: 'original', share: 3000, needed: 50 }, { version: 'new', share: 7000, needed: 50 }],
            goal, furtherGoals: [], limits: [],
        };
        const filtered = { ...comparison, furtherGoals: [{ ...goal, id: 'goal:0', step: {
            event: 'preview', propertyFilter: { key: 'plan', value: 'private-plan-segment' },
        } }] };
        const bind = (value: typeof filtered | typeof comparison) => bindDeploymentVersionComparisonV1(value, {
            testId: test.id, round: test.round, allocationRevision: test.allocationRevision,
            startedAtMs: test.startedAtMs, newVisitorsUntilMs: test.newVisitorsUntilMs, resultOnMs: test.resultOnMs,
        });
        const savedOperands = bind(comparison);
        const interruptedPeriod = { fromMs: 11, toMs: 21 };
        const row = {
            mayChange: true as const, environmentId: 'production', environmentName: 'Production', production: true,
            key: 'pricing', revision: 5, serving, content: null, changedAtMs: 31, lastAskedOnDay: null,
        };
        const finishedRound = { result: result(3, 12), choice: { kind: 'ask' as const }, mainGoal: goal };
        const interrupted = [
            { result: result(1, 0), choice: { kind: 'record' as const }, interruptedPeriod: { fromMs: 1, toMs: 11 } },
            { result: result(2, 10), choice: { kind: 'record' as const }, interruptedPeriod },
        ];
        for (const [round, draftComparison, expected] of [
            [{ ...finishedRound, operands: savedOperands }, comparison, savedOperands],
            [finishedRound, filtered, undefined],
        ] as const) {
            const reopened = { ...row, countedResults: [...interrupted, round] };
            const draft = { title: null, sentence: null, choices: [], testReading: {
                decision: 'manual' as const, allocationRevision: test.allocationRevision, comparison: draftComparison,
            } };
            const withoutDraft = projectDeploymentVersionReadRow(reopened, serving, null).environment;
            const withDraft = projectDeploymentVersionReadRow(reopened, serving, draft).environment;
            for (const environment of [withoutDraft, withDraft]) {
                expect(environment.countedRounds).toMatchObject([
                    { interruptedPeriod, comparison: { round: 2, versions: [{ assigned: 10 }] } },
                    { comparison: { round: 3 } },
                ]);
                expect(environment.countedRounds?.[0]).not.toHaveProperty('operands');
                expect(environment.mainGoal).toEqual(goal);
            }
            // Started without words of its own: each measure is called after its event, never after its id.
            expect(measureOf({ comparison: withoutDraft.test!.reading!.comparison as TestComparison, measures: withoutDraft.test!.reading!.measures }, 'goal').title).toBe('signed-up');
            const withoutDraftReading = withoutDraft.test?.reading;
            const withDraftReading = withDraft.test?.reading;
            expect(withoutDraftReading?.state).toBe('settled');
            expect(withDraftReading).toMatchObject({ state: 'settled', operands: bind(draftComparison) });
            if (expected) expect(withoutDraftReading).toMatchObject({ operands: expected });
            else expect(withoutDraftReading).not.toHaveProperty('operands');
        }

        const gap = { reason: 'monthly-allowance' as const, since: 23, refusedAt: 35 };
        for (const [savedGap, expectedDay] of [[gap, '35'], [{ reason: gap.reason, since: gap.since }, '23']] as const) {
            const reopened = { ...row, countedResults: [{
                ...finishedRound, operands: savedOperands,
                result: { ...finishedRound.result, case: 'missing-evidence' as const, gaps: [savedGap] },
            }] };
            const { environment } = projectDeploymentVersionReadRow(reopened, serving, null);
            const reading = environment.test?.reading;
            expect(reading?.state).toBe('settled');
            if (reading?.state !== 'settled') throw new Error('Expected the settled reading');
            expect(reading.operands?.gaps).toEqual([savedGap]);
            expect(testAnswer(reading, environment.choices, String)?.description)
                .toBe(t('visitorVersions.gapAllowance', { since: expectedDay }));
        }
    });

    it('never calls a measure by the id it is stored under', () => {
        const nameless = { comparison: { goals: [], limits: [] } as unknown as TestComparison, measures: {} };
        for (const id of ['goal', 'exploratory:0', 'limit:0']) expect(measureOf(nameless, id).title).not.toContain(id);
    });

    it('joins two Environments by key in one demanded page and applies only relevant Home wakes', async () => {
        const test = row('test', 'offers');
        const production = row('production', 'offers');
        const unrelated = row('production', 'unrelated');
        const initial = { ok: true as const, value: { items: [test, production, unrelated] } };
        const next = createDeferred<typeof initial>();
        const listVersionRows = vi.fn<NonNullable<DeploymentReadTransportV1['listVersionRows']>>()
            .mockResolvedValue(initial).mockImplementationOnce(async () => initial).mockImplementationOnce(() => next.promise);
        const unreachable = async () => { throw new Error('The Changes page uses only the project version read'); };
        const controller = createDeploymentReadControllerV1({
            scope,
            transport: { listVersionRows, listEnvironments: unreachable, readEnvironment: unreachable,
                readReceipt: unreachable, listHistory: unreachable },
        });
        const lease = controller.acquireChanges(hidden);
        const wake = (projectSourceId: string) => {
            const change = buildDeploymentAccountChangeV1({ projectSourceId, environmentId: 'production', activityChanged: true, revision: 2 });
            const hint = readDeploymentHomeWake({ serverId: scope.serverId, changeKinds: ['account'], entityIds: [change.entityId] });
            if (hint && hint !== 'all') controller.invalidate(hint);
        };
        try {
            wake('source');
            expect(listVersionRows).not.toHaveBeenCalled();
            lease.setDemand(shown);
            await lease.refresh();
            expect(listVersionRows).toHaveBeenCalledTimes(1);
            const old = lease.getSnapshot().value?.items;
            expect(old?.map(change => [change.key, change.environments.map(environment => environment.environmentId)])).toEqual([
                ['offers', ['test', 'production']], ['unrelated', ['production']],
            ]);
            wake('other-source');
            expect(listVersionRows).toHaveBeenCalledTimes(1);
            wake('source');
            expect(lease.getSnapshot().value?.items).toBe(old);
            expect(listVersionRows).toHaveBeenCalledTimes(2);
            next.resolve({ ok: true, value: { items: [test, row('production', 'offers', 2), unrelated] } });
            await lease.refresh();
            expect(lease.getSnapshot().value?.items[0]?.environments.map(environment => environment.revision)).toEqual([1, 2]);
            expect(lease.getSnapshot().value?.items[1]).toBe(old?.[1]);
            lease.release();
            wake('source');
            expect(listVersionRows).toHaveBeenCalledTimes(2);
        } finally {
            lease.release();
            controller.retire();
        }
    });

    it('returns the original stale-write cause after the Changes page receives the newest row', async () => {
        const listVersionRows = vi.fn<NonNullable<DeploymentReadTransportV1['listVersionRows']>>()
            .mockResolvedValueOnce({ ok: true, value: { items: [row('production', 'offers')] } })
            .mockResolvedValueOnce({ ok: true, value: { items: [row('production', 'offers', 2)] } });
        const unreachable = async () => { throw new Error('The Changes page uses only the project version read'); };
        const controller = createDeploymentReadControllerV1({ scope,
            transport: { listVersionRows, listEnvironments: unreachable, readEnvironment: unreachable,
                readReceipt: unreachable, listHistory: unreachable },
        });
        const lease = controller.acquireChanges(shown);
        try {
            await lease.refresh();
            const failure = { ok: false as const, error: 'deployment_conflict', errorCode: 'deployment_conflict',
                effectAttempted: false, requestId: 'stale-edit' };
            await expect(settleDeploymentVersionActionResult(failure, controller.refreshChanges)).resolves.toMatchObject({
                status: 'changedMeanwhile', code: 'deployment_conflict', failure,
            });
            expect(lease.getSnapshot().value?.items[0]?.environments[0]?.revision).toBe(2);
        } finally {
            lease.release();
            controller.retire();
        }
    });

    it('retains the Action refusal without reading the page again', async () => {
        const refresh = vi.fn(async () => {});
        const refusal = { ok: false as const, error: 'deployment_access_denied', errorCode: 'deployment_access_denied',
            details: { reason: 'environment_right_required' }, requestId: 'restricted-edit', effectAttempted: false };
        await expect(settleDeploymentVersionActionResult(refusal, refresh)).resolves.toEqual({
            status: 'refused', reason: 'noRight', code: refusal.errorCode, failure: refusal,
        });
        expect(refresh).not.toHaveBeenCalled();
    });

    it('retains the approval request without reading the page again', async () => {
        const refresh = vi.fn(async () => {});
        const approval = { kind: 'approval_request_created', artifactId: 'to-review', actionId: 'deployment.version.save' };
        await expect(settleDeploymentVersionActionResult({ ok: true, result: approval }, refresh)).resolves.toEqual({
            status: 'approval', approvalId: 'to-review', approval,
        });
        expect(refresh).not.toHaveBeenCalled();
    });
});
