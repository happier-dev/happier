import { describe, expect, it } from 'vitest';
import {
    executeWorkflowVisitorPhaseV1, recordWorkflowVisitorRoundsV1, WorkflowVisitorFinishInputV1Schema, WorkflowVisitorPreviewsInputV1Schema,
    WorkflowVisitorRecordInputV1Schema, WorkflowVisitorRoundRecordV1Schema, WorkflowVisitorStartInputV1Schema,
} from './workflowVisitorReleaseV1.js';
import { executeWorkflowExperimentV1, WorkflowExperimentInputV1Schema } from './workflowExperimentV1.js';
import { WORKFLOW_FINAL_REPORT_RESULT_V1 } from './workflowWorkspaceV1.js';

const list = { items: [{
    environmentId: 'site', environmentName: 'Website', key: 'trial', production: true,
    mayChange: true as const, revision: 12, content: null, changedAtMs: 1, lastAskedOnDay: null,
    serving: {
        test: null, originalVersionId: 'original', allowedOrigins: ['https://site.test'],
        versions: [{ id: 'original', value: { kind: 'branch' as const, name: 'main' } }],
        rules: [{ id: 'ordinary', kind: 'everyone' as const, off: false, versionId: 'original' }],
    },
}] };
const address = { kind: 'visitors', serverId: 'home', environmentId: 'site', key: 'trial' } as const;

describe('visitor round release', () => {
    it('selects stable version names for one round, distinct from the next round', async () => {
        const first = await executeWorkflowVisitorPhaseV1({
            phase: 'visitor_plan', address, list, round: 1, shares: [50, 25, 25], maxRounds: 2,
            timing: { roundDays: 1, readingAfterDays: 1, endsAtMs: 200_000_000 },
        }, { nowMs: 0, runId: 'run-a' });
        const [site] = list.items;
        const kept = { id: 'run-a-1-2', value: { kind: 'branch' as const, name: 'kept' } };
        const earlier = { id: 'run-a-1-1', value: { kind: 'branch' as const, name: 'earlier' } };
        const nextList = { items: [{ ...site, serving: {
            ...site.serving,
            versions: [...site.serving.versions, earlier, kept],
            rules: [{ ...site.serving.rules[0], versionId: kept.id }],
        } }] };
        const next = await executeWorkflowVisitorPhaseV1({
            phase: 'visitor_plan', address, list: nextList, round: 2, shares: [50, 25, 25], maxRounds: 2,
            timing: { roundDays: 1, readingAfterDays: 1, endsAtMs: 200_000_000 },
        }, { nowMs: 0, runId: 'run-a' });
        expect(first).toMatchObject({ ok: true, versions: [
            { id: 'run-a-1-1', branch: 'run-a-1-1' },
            { id: 'run-a-1-2', branch: 'run-a-1-2' },
        ] });
        expect(next).toMatchObject({
            ok: true,
            baselineVersionId: kept.id,
            existingVersionIds: ['original', earlier.id, kept.id],
            versions: [
                { id: 'run-a-2-1', branch: 'run-a-2-1' },
                { id: 'run-a-2-2', branch: 'run-a-2-2' },
            ],
        });
    });

    it('prepares duration for the first switch and reuses the start receipt on later rounds', async () => {
        const dayMs = 86_400_000;
        const requestedAt = 12 * 60 * 60 * 1_000;
        const input = {
            phase: 'visitor_start', address, timing: { roundDays: 1, readingAfterDays: 0, endsAtMs: null, durationMs: 2 * 86_400_000 },
            winner: 'person', comparison: { goal: { id: 'signup', unit: 'rate', direction: 'higher', kind: 'rate',
                windowMs: dayMs, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
            saved: { environmentId: 'site', key: 'trial', revision: 12 }, ruleId: 'ordinary',
            baselineVersionId: 'original', versions: [{ id: 'new', branch: 'new', share: 50 }], shares: [50, 50], maxRounds: 2,
        };
        const prepare = (value: unknown, nowMs: number) =>
            executeWorkflowVisitorPhaseV1(WorkflowVisitorStartInputV1Schema.parse(value), { nowMs, runId: 'run-a' });
        const first = await prepare(input, requestedAt);
        expect(first).toMatchObject({ ok: true, start: {
            newVisitorsUntilMs: null, resultOnMs: null,
            firstRoundDuration: { enrollmentMs: dayMs, readingDelayMs: 0, totalMs: 2 * dayMs },
        } });
        expect(first).not.toHaveProperty('start.endsAtMs');
        const startedAt = requestedAt + 1;
        const endsAtMs = startedAt + 2 * dayMs;
        const previous = { ...input.saved, testId: 'test', round: 1, allocationRevision: 13, endsAtMs };
        const next = await prepare({ ...input, previous }, startedAt + dayMs);
        expect(next).toMatchObject({ ok: true, start: { endsAtMs, resultOnMs: endsAtMs } });
        expect(next).not.toHaveProperty('start.firstRoundDuration');
        const finished = await executeWorkflowVisitorPhaseV1(WorkflowVisitorFinishInputV1Schema.parse({
            phase: 'visitor_finish', address, endsAtMs: null,
            rounds: [{ 'visitor-round': { 'visitor-record': { round: 1, keep: null } } },
                { 'visitor-round': { 'visitor-record': { round: 2, keep: null, endsAtMs } } }],
        }), { nowMs: endsAtMs, runId: 'run-a' });
        expect(finished).toMatchObject({ endsAtMs, end: 'time' });
    });

    it('asks the person to choose after the only round is read, within the reviewed whole-run duration', async () => {
        const dayMs = 86_400_000;
        const requestedAt = 12 * 60 * 60 * 1_000;
        const timing = { roundDays: 1, readingAfterDays: 0, endsAtMs: null, durationMs: 3 * dayMs };
        const prepared = await executeWorkflowVisitorPhaseV1({
            phase: 'visitor_start', address, timing, winner: 'person',
            comparison: { goal: { id: 'signup', unit: 'rate', direction: 'higher', kind: 'rate',
                windowMs: dayMs, step: { event: 'signup' } }, furtherGoals: [], limits: [] },
            saved: { environmentId: 'site', key: 'trial', revision: 12 }, ruleId: 'ordinary',
            baselineVersionId: 'original', versions: [{ id: 'new', branch: 'new', share: 50 }],
            shares: [50, 50], maxRounds: 1,
        }, { nowMs: requestedAt, runId: 'run-a' });
        if (!('start' in prepared) || !prepared.start.firstRoundDuration) throw new Error('Expected durations for the first switch');
        const { enrollmentMs, readingDelayMs, totalMs } = prepared.start.firstRoundDuration;
        const startedAtMs = requestedAt + 1;
        const endsAtMs = startedAtMs + totalMs;
        const question = await executeWorkflowVisitorPhaseV1({
            phase: 'visitor_question', address, winner: 'person', nextRound: 'ask', endsAtMs, revision: 13,
            versions: [{ id: 'new', branch: 'new', share: 50 }], baselineVersionId: 'original',
        }, { nowMs: startedAtMs + enrollmentMs + readingDelayMs, runId: 'run-a' });
        expect(question).toMatchObject({ askWinner: true, askNext: false,
            answerUntil: new Date(startedAtMs + timing.durationMs).toISOString() });
    });

    it('preserves the release owner’s typed answer and refuses unchecked live code', async () => {
        const commit = 'a'.repeat(40);
        const release = { phase: 'visitor_release', address, sessionId: 'builder', projectSourceId: 'source',
            pullRequestUrl: 'https://forge.test/owner/project/pull/42', checkedCommit: commit } as const;
        const readRelease = async () => ({ kind: 'not_deployed' } as const);
        await expect(executeWorkflowVisitorPhaseV1(release, { nowMs: 0, runId: 'run-a', readRelease }))
            .resolves.toEqual({ ok: false, evidence: { kind: 'not_deployed' } });
        await expect(executeWorkflowVisitorPhaseV1({
            phase: 'visitor_previews', planned: [{ id: 'a', branch: 'a', share: 25 }],
            baselineShare: 75, fallback: false, previews: [{ versionId: 'a', available: true }],
        }, { nowMs: 0, runId: 'run-a' })).resolves.toMatchObject({ ok: false, reason: 'fallback_unverified' });
    });

    it('keeps only checked previews at their admitted shares and returns the remainder to the baseline', async () => {
        const plan = [
            { id: 'run-a-1-1', branch: 'run-a-1-1', share: 25 },
            { id: 'run-a-1-2', branch: 'run-a-1-2', share: 25 },
        ];
        expect(await executeWorkflowVisitorPhaseV1({
            phase: 'visitor_previews', planned: plan, baselineShare: 50, fallback: true,
            previews: [
                { versionId: plan[0]!.id, available: false },
                { versionId: plan[1]!.id, available: true, picture: { uri: 'https://site.test/two.png' } },
            ],
        }, { nowMs: 0, runId: 'run-a' })).toEqual({
            ok: true, versions: [plan[1]], checkedVersions: [plan[1]], shares: [75, 25],
            ideas: [{ versionId: plan[0]!.id, fate: 'broken' },
                { versionId: plan[1]!.id, picture: { uri: 'https://site.test/two.png' } }],
        });
    });
});

describe('visitor recorded view', () => {
    it('calls a version by its maker’s name, also in the round after it was kept', async () => {
        const context = { nowMs: 1_000, runId: 'run-a' };
        const kept = { id: 'run-a-1-1', branch: 'run-a-1-1', share: 50 };
        const next = { id: 'run-a-2-1', branch: 'run-a-2-1', share: 50 };
        const previews = (planned: typeof kept, name: string) => executeWorkflowVisitorPhaseV1(WorkflowVisitorPreviewsInputV1Schema.parse({
            phase: 'visitor_previews', planned: [planned], baselineShare: 50, fallback: true, previews: [{ versionId: planned.id, available: true }],
            made: [{ versionId: planned.id, address: 'https://site.test/preview', name }],
        }), context);
        const first = await previews(kept, 'What comes on Friday');
        const second = await previews(next, 'Free returns, said first');
        if (!('ideas' in second)) throw new Error('Expected the checked versions');
        const branch = (id: string) => ({ id, value: { kind: 'branch' as const, name: id } });
        const running = { items: [{ ...list.items[0]!, serving: { ...list.items[0]!.serving,
            versions: [branch(kept.id), branch(next.id), { id: 'original', value: { kind: 'branch' as const, name: 'main' } }],
            test: { id: 'test', round: 2, allocationRevision: 12, ruleId: 'ordinary', startedAtMs: 1, newVisitorsUntilMs: 2_000, resultOnMs: 3_000,
                endsAtMs: 4_000, state: 'running' as const, endedAtMs: null, keptVersionId: null,
                shares: [{ versionId: kept.id, percent: 50 }, { versionId: next.id, percent: 50 }] },
        } }] };
        const view = await executeWorkflowVisitorPhaseV1({ phase: 'visitor_view', address, list: running,
            started: { environmentId: 'site', key: 'trial', revision: 12, testId: 'test', round: 2, allocationRevision: 12 }, ideas: [...second.ideas] }, context);
        const recorded = recordWorkflowVisitorRoundsV1([{ round: 1, keep: null, previews: first }, { round: 2, keep: null, previews: second, view }]
            .map(row => WorkflowVisitorRoundRecordV1Schema.parse(row)));
        expect(recorded.versions).toEqual([
            expect.objectContaining({ id: kept.id, name: 'What comes on Friday' }),
            expect.objectContaining({ id: next.id, name: 'Free returns, said first' }),
        ]);
    });
    it.each(['results', 'person', 'refused'] as const)('returns only the chosen build in the final result (%s)', async by => {
        const context = { nowMs: 100_000_000, runId: 'run-a' };
        const endsAtMs = 200_000_000;
        const earlier = { id: 'run-a-1-1', branch: 'earlier', share: 25 };
        const later = { id: 'run-a-2-1', branch: 'later', share: 25 };
        const earlierReport = { summary: 'Earlier page', deliverables: [{ kind: 'artifact',
            artifactId: '00000000-0000-4000-8000-000000000ec0', bodyVersion: 3 }] };
        const laterReport = { summary: 'Later page', deliverables: [{ kind: 'artifact',
            artifactId: '00000000-0000-4000-8000-000000000ec1', bodyVersion: 2 }] };
        const keep = { environmentId: address.environmentId, key: address.key, revision: 16 };
        const record = (input: unknown) => executeWorkflowVisitorPhaseV1(WorkflowVisitorRecordInputV1Schema.parse(input), context);
        const first = await record({ phase: 'visitor_record', address, endsAtMs, round: 1, planned: [earlier],
            reports: [{ versionId: earlier.id, report: earlierReport }] });
        const second = await record({ phase: 'visitor_record', address, endsAtMs, round: 2, planned: [later],
            reports: [{ versionId: later.id, report: laterReport }],
            ...(by === 'results' ? { autoKeptVersionId: later.id }
                : { keepRequested: earlier.id, ...(by === 'person' ? { keep } : {}) }) });
        const visitors = await executeWorkflowVisitorPhaseV1(WorkflowVisitorFinishInputV1Schema.parse({
            phase: 'visitor_finish', address, endsAtMs, rounds: [{ 'visitor-round': { 'visitor-record': first } }, { 'visitor-round': { 'visitor-record': second } }],
        }), context);
        const result = await executeWorkflowExperimentV1(WorkflowExperimentInputV1Schema.parse({ phase: 'finish', mode: 'compare', visitors }),
            async () => undefined, async () => undefined);
        expect(result).toHaveProperty('visitors.keep', { by: by === 'results' ? 'results' : 'person',
            versionId: by === 'results' ? later.id : earlier.id, state: by === 'refused' ? 'refused' : 'confirmed' });
        expect(result).not.toHaveProperty('visitors.report');
        if (by === 'refused') expect(result).not.toHaveProperty(WORKFLOW_FINAL_REPORT_RESULT_V1);
        else expect(result).toHaveProperty(WORKFLOW_FINAL_REPORT_RESULT_V1, by === 'results' ? laterReport : earlierReport);
    });
    it('reopens the named limits and the outcome of each non-qualifying version', async () => {
        const split = { serverId: address.serverId, environmentId: address.environmentId, key: address.key,
            testId: 'test', round: 1, allocationRevision: 15 };
        const round = { round: split.round, previews: { ideas: [
            { versionId: 'b', picture: { uri: 'https://site.test/b.png' }, fate: 'shown' as const },
            { versionId: 'c', fate: 'shown' as const },
        ] } };
        const result = await executeWorkflowVisitorPhaseV1({
            phase: 'visitor_finish', address, endsAtMs: 200_000_000, rounds: [{
                'visitor-round': { 'visitor-record': round },
            }, {
                'visitor-round': { 'visitor-record': { round: 2, reading: { state: 'settled', split, tries: [
                    { versionId: 'b', assigned: 30, confirmed: null, outcome: 'broke',
                        limits: [{ id: 'errors', name: 'Checkout still works', judgment: 'worse' }] },
                    { versionId: 'c', assigned: 24, confirmed: null, outcome: 'worse', limits: [] },
                ] } } },
            }],
        }, { nowMs: 100_000_000, runId: 'run-a' });
        expect(result).toMatchObject({ rounds: [{ round: 1, ideas: round.previews.ideas, results: [
            { versionId: 'b', outcome: 'broke',
                limits: [{ name: 'Checkout still works', judgment: 'worse' }] },
            { versionId: 'c', outcome: 'worse', limits: [] },
        ] }] });
    });
});

describe('visitor answer', () => {
    it('passes the acknowledged Keep forward to the live check of the next round', async () => {
        const input = {
            phase: 'visitor_permission', address, nextRound: 'ask', endsAtMs: 200_000_000,
            planned: true, checked: true, askWinner: true, askNext: true, revision: 15,
            decision: { show: true, keep: { expectedRevision: 15, versionId: 'b' } },
        };
        const context = { nowMs: 100_000_000, runId: 'run-a' };
        await expect(executeWorkflowVisitorPhaseV1(input, context)).resolves.toEqual({ show: false });
        await expect(executeWorkflowVisitorPhaseV1({
            ...input, keep: { environmentId: address.environmentId, key: address.key, revision: 16 },
        }, context)).resolves.toEqual({ show: true, revision: 16, keptVersionId: 'b' });
    });

    it.each([undefined, 'b'])('honours the chosen version when the favoured version is %s', async favouredVersionId => {
        const published = { id: 'b', branch: 'b', share: 50 };
        const before = await executeWorkflowVisitorPhaseV1({
            phase: 'visitor_question', address, winner: 'person', nextRound: 'ask', endsAtMs: 200_000_000,
            versions: [published], baselineVersionId: 'original', revision: 15,
            ...(favouredVersionId === undefined ? {} : { favouredVersionId }),
        }, { nowMs: 100_000_000, runId: 'run-a' });
        expect(before).toMatchObject({ askWinner: true, eligibleVersions: ['original', 'b'] });
        const question = { askWinner: true, askNext: true, eligibleVersions: ['original', 'b'] };
        const decide = (versionId: string) => executeWorkflowVisitorPhaseV1({
            phase: 'visitor_decision', address, revision: 15, question,
            explicitAnswer: { choice: 'keep_and_show', versionId },
        }, { nowMs: 100_000_000, runId: 'run-a' });
        await expect(decide('original')).resolves.toMatchObject({
            show: true, keep: { versionId: 'original', expectedRevision: 15 },
        });
        await expect(decide('b')).resolves.toMatchObject({ show: true, keep: { versionId: 'b' } });
        await expect(decide('unshown')).resolves.toEqual({ show: false, reason: 'choice_unavailable' });
        await expect(executeWorkflowVisitorPhaseV1({
            phase: 'visitor_decision', address, revision: 15, question,
            explicitAnswer: { choice: 'keep' },
        }, { nowMs: 100_000_000, runId: 'run-a' })).resolves.toEqual({ show: false, reason: 'choice_unavailable' });
    });
});
