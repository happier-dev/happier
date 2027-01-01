import { SessionWorkTimelinePageV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionRunListResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { deriveAgentActivityEntries, toLocalAgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { deriveExecutionRunSubagents } from '@/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';
import { notifyExecutionRunActivityFromUpdate, readRunningExecutionRunRosterSnapshot, subscribeRunningExecutionRunRoster } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';

import { projectWork, type WorkProjectionInput } from './workProjection';
import { projectSessionWorkTimeline } from './workTimelineProducer';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
import * as presentation from '@happier-dev/plugin-ui/presentation';

const lead = { key: 'session:lead', title: 'Lead', agentId: 'claude', startedAtMs: 0 };
const openEnd = { kind: 'ongoing' } as const;

describe('Work Timeline layout', () => {
    it('replays the observed participants, opens no content without a locator, and separates silence from a return', () => {
        const input = {
            lead,
            branches: [
                { key: 'silent', title: null, agentId: 'codex', starterKey: lead.key, startedAtMs: 1,
                    end: { kind: 'ended', atMs: 5 } },
                { key: 'helper', title: 'Helper', agentId: 'claude', starterKey: lead.key, startedAtMs: 2,
                    end: { kind: 'returned', atMs: 8, recipientKey: 'replacement' } },
                { key: 'replacement', title: 'Replacement', agentId: 'codex', starterKey: lead.key, startedAtMs: 3,
                    end: openEnd },
                { key: 'child', title: 'Child', agentId: 'codex', starterKey: 'helper', startedAtMs: 6,
                    end: { kind: 'ended', atMs: null } },
            ],
            events: [
                { kind: 'agent_changed', key: 'model', atMs: 4, branchKey: 'helper', agentId: 'claude', modelId: 'changed-model' },
                { kind: 'exchange', key: 'sent', atMs: 8, senderKey: 'helper', recipientKey: 'replacement', open: null },
            ],
        } satisfies presentation.HappierWorkTimelineInput<never>;
        expect(presentation.buildHappierWorkTimeline).toBeTypeOf('function');
        const result = presentation.buildHappierWorkTimeline(input);
        expect(result).toEqual(presentation.buildHappierWorkTimeline(structuredClone(input)));
        const line = (key: string) => result.lines.find((candidate) => candidate.key === key);
        expect(line('silent')).toMatchObject({ column: 1, returnToKey: null, endRow: expect.any(Number) });
        expect(line('helper')).toMatchObject({ column: 2, startFromKey: lead.key, depth: 1, returnToKey: 'replacement' });
        expect(line('child')).toMatchObject({ column: 1, startFromKey: 'helper', depth: 2, returnToKey: null });
        expect(result.rows[line('child')!.endRow!]?.atMs).toBeNull();
        expect(result.rows.flatMap((row) => row.events)).toEqual(input.events);
    });

    it('folds eight starts from one actor at one time and releases the column only after the last finish', () => {
        const result = presentation.buildHappierWorkTimeline({
            lead,
            branches: [
                ...Array.from({ length: 8 }, (_, index) => ({
                    key: `worker-${index}`, title: null, agentId: 'codex', starterKey: lead.key, startedAtMs: 10,
                    end: { kind: 'ended' as const, atMs: 11 + index },
                })),
                { key: 'overlapping', title: null, agentId: 'codex', starterKey: lead.key, startedAtMs: 15,
                    end: { kind: 'ended', atMs: 16 } },
                { key: 'next', title: null, agentId: 'codex', starterKey: lead.key, startedAtMs: 19, end: openEnd },
            ],
            events: [],
        });
        expect(result.lines.map((line) => [line.members.length, line.column])).toEqual([[8, 1], [1, 2], [1, 1]]);
    });

    it('folds those of one lead only from where their lines no longer fit, and keeps whoever needs somebody on a line of their own', () => {
        const branch = (key: string, starterKey: string, startedAtMs: number) => ({ key, title: null, agentId: 'codex', starterKey, startedAtMs, end: openEnd });
        const input = {
            lead,
            branches: [branch('screens', lead.key, 5), ...Array.from({ length: 12 }, (_, index) => branch(`screen-${index}`, 'screens', 30 - index))],
            events: [],
        };
        const drawn = (columns: number) => presentation.buildHappierWorkTimeline({ ...input, fold: { columns, apart: new Set(['screen-3']) } })
            .lines.map(({ key, members, startRow }) => [key, members.length, startRow]);
        expect(drawn(14)).toHaveLength(13);
        // It begins with the first of them, whatever order they are reported in.
        expect(drawn(13)).toEqual([['screens', 1, 1], ['screen-11', 11, 2], ['screen-3', 1, 3]]);
    });
});

function workFixture(): WorkProjectionInput {
    const session = createSessionListRenderableSessionFixture({ active: true });
    const report = (sessionId: string, managerSessionId: string, createdAt: number) => ({
        sessionId, managerSessionId, title: sessionId, createdAt, agentId: 'claude', facts: [],
        atMs: 99,
        statusFacts: readSessionWorkStatusFacts(session, 100),
        stalled: false,
        archived: false,
    });
    return {
        sessionId: 'lead',
        reportSessions: [report('replacement', 'lead', 3), report('helper', 'replacement', 2)],
        agentEntries: [{
            id: 'silent', kind: 'subagent', status: 'failed', startedAtMs: 5, endedAtMs: 6,
            title: 'Silent', metaDetail: null, provenance: 'local', detailState: 'loaded',
            parentId: null, runId: null, sidechainId: null, subagentId: null, attentionKinds: [],
        }],
        workflowHeadlineRuns: [],
        managedRuns: [{
            run: createWorkflowRunSummaryFixture({
                id: 'workflow', state: 'failed', finishedAt: new Date(7).toISOString(),
                startedBy: 'agent', origin: { kind: 'direct', originSessionId: 'helper' },
            }),
            title: 'Workflow', word: 'failed',
        }],
        ownTriggerRunIds: new Set(),
        describeAgentStatus: (entry) => entry.status,
        describeProgress: () => '',
    };
}

it('keeps observed start and end facts inside Work without promoting the current manager or latest activity', () => {
    const work = projectWork(workFixture());
    expect(work.sessions.find(({ key }) => key === 'session:helper')).toMatchObject({
        parentKey: 'session:replacement', atMs: 99, timelineStartedAtMs: 2,
    });
    expect(work.agents[0]).toMatchObject({
        timelineStartedAtMs: 5, timelineEndedAtMs: 6,
    });
    expect(work.workflows[0]).toMatchObject({
        timelineStarterKey: 'session:helper', timelineEndedAtMs: 7,
    });
});

it('opens Work Timeline on existing facts and reads nothing from the projection while closed', () => {
    const work = projectWork(workFixture());
    let reads = 0;
    const input = {
        active: false, lead, history: { kind: 'older_home' as const },
        get projection() {
            reads += 1;
            return work;
        },
    };
    expect(projectSessionWorkTimeline(input)).toBeNull();
    expect(reads).toBe(0);
    input.active = true;
    const timeline = projectSessionWorkTimeline(input)!;
    expect(timeline.events).toEqual([]);
    const lines = presentation.buildHappierWorkTimeline(timeline).lines;
    expect(lines.find(({ key }) => key === 'session:helper')).toMatchObject({
        startFromKey: null, returnToKey: null,
    });
    expect(lines.find(({ key }) => key === 'agent:silent')).toMatchObject({
        endRow: expect.any(Number), returnToKey: null,
    });
    expect(lines.find(({ key }) => key === 'run:workflow')).toMatchObject({
        startFromKey: 'session:helper', returnToKey: null,
    });
    expect(projectSessionWorkTimeline(input)).toEqual(timeline);
});

it.each([2, 20])('draws a returned result from one Run list of %i, with no second event', async (count) => {
    const readList = vi.fn(async () => answerReader(ExecutionRunListResponseSchema).parse({
        runs: Array.from({ length: count }, (_, index) => ({
            runId: String(index), callId: `call-${index}`, sidechainId: `side-${index}`,
            intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
            status: index === 1 ? 'cancelled' : 'succeeded', startedAtMs: 2, finishedAtMs: 4,
            resultRecipientSessionId: index === 0 && count === 20 ? 'replacement' : 'lead', resultOutstanding: false,
            ...(index === 0 ? { resultReturnedAt: 8 } : {}),
        })),
    }).runs);
    const address = { serverId: `timeline-runs-${count}`, sessionId: 'lead' };
    const unsubscribe = subscribeRunningExecutionRunRoster(address, () => {}, readList, () => true);
    try {
        await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address).finishedRuns).toHaveLength(count));
        const [returned] = readRunningExecutionRunRosterSnapshot(address).finishedRuns;
        const { resultReturnedAt: _time, resultRecipientSessionId: _recipient, resultOutstanding: _outstanding, ...clearRun } = returned!;
        notifyExecutionRunActivityFromUpdate(address.serverId, { type: 'execution-run-updated', sessionId: address.sessionId, run: clearRun });
        const { finishedRuns } = readRunningExecutionRunRosterSnapshot(address);
        const subagents = deriveExecutionRunSubagents({ messages: [], activeExecutionRuns: finishedRuns });
        const byId = new Map(subagents.map(subagent => [subagent.id, subagent.runRef]));
        const { entries } = deriveAgentActivityEntries({
            headline: null, local: subagents.map(subagent => toLocalAgentActivityEntry({ subagent })),
        });
        const projection = projectWork({ ...workFixture(), agentEntries: entries, readExecutionRunResult: id => byId.get(id) });
        const page = SessionWorkTimelinePageV1Schema.parse({ nextCursor: null, exchanges: [], personInputs: [], members: [] });
        const timeline = projectSessionWorkTimeline({ active: true, lead, history: { kind: 'ready', pages: [page] }, projection })!;
        expect(timeline.branches.find(branch => branch.key === 'agent:execution_run:0')?.end).toEqual({
            kind: 'returned', atMs: 8, recipientKey: count === 20 ? 'session:replacement' : lead.key,
        });
        expect(timeline.branches.find(branch => branch.key === 'agent:execution_run:1')?.end).toEqual({ kind: 'ended', atMs: 4 });
        if (count === 20) {
            expect(timeline.branches.find(branch => branch.key === 'agent:execution_run:2')?.end).toEqual({ kind: 'ended', atMs: 4 });
        }
        expect(timeline.events).toEqual([]);
        expect(readList).toHaveBeenCalledTimes(1);
    } finally { unsubscribe(); }
});

it('projects Timeline halts until the same worker really begins another turn', () => {
    const turn = (turnId: string, status: string, startedAt: number, endedAt: number | null) => ({
        turnId, agentId: 'claude', initiator: null, status, startedAt, endedAt,
    });
    const member = (sessionId: string, turns: unknown[]) => ({
        sessionId, starterSessionId: sessionId === 'lead' ? null : 'lead', startedAt: 0, endedAt: null, turns, models: [],
    });
    const page = SessionWorkTimelinePageV1Schema.parse({ nextCursor: null, exchanges: [], personInputs: [], members: [
        member('lead', [
            turn('other-worker-started', 'completed', 12, 14),
            turn('stopped', 'cancelled', 23, 24),
            turn('old-home-failure', 'failed', 30, 31),
            { ...turn('unknown-failure', 'failed', 36, 38), lastRuntimeIssue: { source: 'stream_error', occurredAt: 37 } },
        ]),
        member('helper', [
            turn('continued', 'completed', 20, 21),
            { ...turn('account-limit', 'failed', 5, 10), lastRuntimeIssue: { source: 'usage_limit', occurredAt: 9 } },
            { ...turn('computer-lost', 'failed', 40, 42), lastRuntimeIssue: {
                source: 'stream_error', code: SESSION_HOST_LOST_TURN_ISSUE_CODE, occurredAt: 41,
            } },
        ]),
    ] });
    const timeline = projectSessionWorkTimeline({
        active: true, lead, projection: projectWork(workFixture()), history: { kind: 'ready', pages: [page] },
    });
    const told = (branchKey: string) => timeline!.events.flatMap(event => (event.kind === 'interruption' || event.kind === 'resumed') && event.branchKey === branchKey
        ? [[event.kind === 'interruption' ? event.cause : 'went on', event.atMs]] : []);
    // A Home that doesn't say why a turn failed gets no cause made up for it.
    expect(told('session:lead')).toEqual([['stopped', 24], ['went on', 30], ['failed', 38]]);
    expect(told('session:helper')).toEqual([['limit', 10], ['went on', 20], ['computer', 42]]);
});

it('draws a helper of this lead that never worked and never wrote, with no starter it cannot prove', () => {
    const timeline = projectSessionWorkTimeline({
        active: true, lead, projection: projectWork(workFixture()),
        history: { kind: 'ready', pages: [{ nextCursor: null, exchanges: [], personInputs: [], members: [
            { sessionId: 'lead', starterSessionId: null, startedAt: 0, endedAt: null, turns: [], models: [] },
            { sessionId: 'helper', starterSessionId: 'lead', startedAt: 2, endedAt: null, turns: [], models: [] },
        ] }] },
    })!;
    expect(timeline.branches.filter(({ key }) => key.startsWith('session:')).map(({ key, agentId, starterKey, startedAtMs }) => [key, agentId, starterKey, startedAtMs]))
        .toEqual([['session:helper', null, 'session:lead', 2], ['session:replacement', 'claude', null, 3]]);
    // Who it stands under is all that is known of its beginning.
    expect(timeline.branches.find(({ key }) => key === 'session:replacement')?.underKey).toBe(lead.key);
});
