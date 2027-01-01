import { expect, it } from 'vitest';
import { buildWorkBoardItemKeyV1, type BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { PluginWorkItemV1 } from '@happier-dev/protocol/plugins/contributions/workItems';
import type { Message } from '@happier-dev/session-core/messages';
import { WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildLatestWorkerUpdates } from '@/sync/store/latestWorkerUpdates';

import { projectSessionWorkTaskPieces } from './sessionWorkTaskItems';
import { projectWork, type WorkProjectionInput } from './workProjection';
import { hasWorkTasksToSave, projectWorkTasksToSave } from './workTasksToSave';

it('offers direct assignments and preserves their identity through return and later starts', () => {
    const report = (sessionId: string, createdAt: number, managerSessionId = 'lead', archived = false) => ({
        sessionId, managerSessionId, createdAt, archived, title: sessionId, agentId: null, facts: [], stalled: false,
        statusFacts: readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
            active: true, activeAt: 100, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 100,
        }), 100),
    });
    const native = (id: string, kind: 'subagent' | 'execution_run' | 'workflow_run', status: 'running' | 'waiting' | 'succeeded' | 'failed',
        startedAtMs: number, runId: string | null = null) => ({
        id, kind, status, title: id, startedAtMs, runId, metaDetail: null, endedAtMs: null, parentId: null,
        subagentId: null, sidechainId: null, detailState: 'unloaded' as const, provenance: 'headline' as const, attentionKinds: [],
    });
    const input: WorkProjectionInput = {
        sessionId: 'lead',
        reportSessions: [report('working', 4), report('already-saved', 1), report('archived', 0, 'lead', true),
            report('grandchild', 0, 'archived')],
        agentEntries: [native('oldest', 'execution_run', 'running', 2, 'run-oldest'),
            native('waiting', 'subagent', 'waiting', 3), native('retry', 'execution_run', 'failed', 5, 'run-failed'),
            native('question', 'execution_run', 'running', 0, 'run-side-question'),
            native('saved-run', 'execution_run', 'running', 0, 'run-saved'),
            native('flow', 'workflow_run', 'running', 0, 'workflow-run'),
            native('assignment', 'workflow_run', 'running', 8, 'assigned-workflow')],
        pieceSources: [
            { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'saved' }, title: 'Saved',
                classification: { state: 'started' }, workerKeys: ['session:already-saved'] },
            { ref: { kind: 'task', ownerAccountId: 'owner', taskId: 'saved-run' }, title: 'Saved Run',
                classification: { state: 'started' }, workerRunId: 'run-saved' },
            { ref: { kind: 'workflow_item', runId: 'workflow-run', path: { blockId: 'no-attempt', scope: [] } },
                title: 'Workflow step without its own worker', classification: { running: true } },
            { ref: { kind: 'assignment', runId: 'assigned-workflow', name: 'assignment' }, title: 'Assigned Work',
                classification: { running: true }, workerKeys: ['run:assigned-workflow'] },
        ],
        workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
    };
    const draft = (work: WorkProjectionInput, messages: Message[] = []) => projectWorkTasksToSave({
        sessionId: 'lead', projection: projectWork(work), latestWorkerUpdates: buildLatestWorkerUpdates(messages),
        readMessage: id => messages.find(message => message.id === id),
        readRunIntent: item => item.open.kind === 'agent_activity' && item.open.runId === 'run-side-question' ? 'side_question' : 'delegate',
    });
    const initial = draft(input);
    expect(initial).toEqual({ sourceId: 'run:run-oldest', parts: [
        { key: 'run:run-oldest', workerKey: 'agent:oldest', title: 'oldest', group: 'working', work: { state: 'working', attempt: { sessionId: 'lead', runId: 'run-oldest' } } },
        { key: 'agent:waiting', workerKey: 'agent:waiting', title: 'waiting', group: 'needs_you', work: { state: 'working', attempt: { sessionId: 'lead' } } },
        { key: 'session:working', workerKey: 'session:working', title: 'working', group: 'working', work: { state: 'working', attempt: { sessionId: 'working' } } },
        { key: 'run:run-failed', workerKey: 'agent:retry', title: 'retry', group: 'waiting',
            endedAttempt: { sessionId: 'lead', runId: 'run-failed' } },
        { key: 'run:assigned-workflow', workerKey: 'run:assigned-workflow', title: 'Assigned Work', group: 'working',
            work: { state: 'working', attempt: { sessionId: 'lead', runId: 'assigned-workflow' } } },
    ] });

    const update = WorkerUpdateV1Schema.parse({
        v: 1, workerKind: 'execution_run', workerId: 'run-oldest', ownerState: 'succeeded', wake: 'finished',
        canInspect: true, headline: 'Delivered', result: 'Checks passed.',
        deliverables: [{ kind: 'artifact', artifactId: 'checks', bodyVersion: 4 }, { kind: 'artifact', artifactId: 'unversioned' }],
    });
    const returned: Message = { kind: 'agent-event', id: 'report', localId: null, createdAt: 100, event: { type: 'worker-update', update } };
    const [oldest, ...rest] = input.agentEntries;
    const otherDevice = draft({
        ...input, reportSessions: [...input.reportSessions].reverse(),
        agentEntries: [native('new', 'execution_run', 'running', 9, 'run-new'), ...rest.reverse(), { ...oldest!, id: 'other-device-entry', status: 'succeeded' }],
    }, [returned]);
    expect(otherDevice.sourceId).toBe(initial.sourceId);
    expect(otherDevice.parts[0]).toEqual({
        key: 'run:run-oldest', workerKey: 'agent:other-device-entry', title: 'oldest', group: 'ready_for_review',
        work: { state: 'returned', attempt: { sessionId: 'lead', runId: 'run-oldest' }, report: 'Checks passed.',
            results: [{ artifactId: 'checks', bodyVersion: 4 }] },
    });
    expect(otherDevice.parts.slice(1, -1)).toEqual(initial.parts.slice(1));
    expect(otherDevice.parts.at(-1)?.key).toBe('run:run-new');

    const quiet: Message = { ...returned, event: { type: 'worker-update', update: WorkerUpdateV1Schema.parse({
        v: 1, workerKind: 'execution_run', workerId: 'run-oldest', ownerState: 'running', wake: 'quiet',
        canInspect: true, headline: 'Quiet for a while', quietV1: { elapsedMs: 600_000 },
    }) } };
    expect(draft({ ...input, agentEntries: [{ ...oldest!, status: 'succeeded' }] }, [quiet]).parts.find(part => part.key === 'run:run-oldest')?.work)
        .toEqual({ state: 'returned', attempt: { sessionId: 'lead', runId: 'run-oldest' } });
});

it('stops at the first qualifying Run when the Work menu checks for an offer', () => {
    const projection = projectWork({
        sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        agentEntries: Array.from({ length: 100 }, (_, index) => ({
            id: `entry-${index}`, kind: 'execution_run', status: 'running', title: `Helper ${index}`, startedAtMs: index,
            runId: `run-${index}`, metaDetail: null, endedAtMs: null, parentId: null, subagentId: null, sidechainId: null,
            detailState: 'unloaded', provenance: 'headline', attentionKinds: [],
        })),
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
    });
    let inspected = 0;
    expect(hasWorkTasksToSave({ sessionId: 'lead', projection, readRunIntent: () => ++inspected === 1 ? 'side_question' : 'delegate' })).toBe(true);
    expect(inspected).toBe(2);
});

it('matches saved Sessions and Runs by worker identity and still offers same-titled native helpers', () => {
    const scope = { serverId: 'home', accountId: 'owner' };
    const statusFacts = readSessionWorkStatusFacts(createSessionListRenderableSessionFixture({
        active: true, activeAt: 100, latestTurnStatus: 'completed', latestTurnStatusObservedAt: 100,
    }), 100);
    const report = (sessionId: string) => ({
        sessionId, managerSessionId: 'lead', title: sessionId, agentId: null, facts: [], statusFacts, stalled: false, archived: false,
    });
    const entries = [
        ['returned-run', 'execution_run', 'succeeded', 'saved-run'],
        ['returned-native', 'subagent', 'succeeded', null],
        ['working-native', 'subagent', 'running', null],
        ['new-native', 'subagent', 'running', null],
    ] as const;
    const saved = [
        { title: 'Returned Session', state: 'ready_for_review', assigneeSessionId: 'returned-session', returnedBy: { sessionId: 'returned-session' } },
        { title: 'new-native', state: 'ready_for_review', assigneeSessionId: 'lead', returnedBy: { sessionId: 'lead', runId: 'saved-run' } },
        { title: 'returned-native', state: 'ready_for_review', assigneeSessionId: 'lead', returnedBy: { sessionId: 'lead' } },
        { title: 'working-native', state: 'started', assigneeSessionId: 'lead', claim: { sessionId: 'lead' } },
        { title: 'Given Session', state: 'unstarted', assigneeSessionId: 'assigned-session' },
    ] as const;
    const linkedRefs: BoardItemRefV1[] = [];
    const items = new Map<string, PluginWorkItemV1>();
    for (const [index, { title, ...facts }] of saved.entries()) {
        const taskId = String(index);
        const ref = { kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: scope.serverId, id: taskId } } as const;
        linkedRefs.push(ref);
        items.set(buildWorkBoardItemKeyV1(ref), {
            title, category: null, linkedSessions: [], task: { address: { ownerAccountId: scope.accountId, taskId }, ...facts },
        });
    }
    const projection = projectWork({
        sessionId: 'lead', reportSessions: [report('returned-session'), report('assigned-session')],
        agentEntries: entries.map(([id, kind, status, runId], startedAtMs) => ({
            id, kind, status, runId, title: id, startedAtMs, metaDetail: null, endedAtMs: null, parentId: null,
            subagentId: null, sidechainId: null, detailState: 'unloaded', provenance: 'headline', attentionKinds: [],
        })),
        pieceSources: projectSessionWorkTaskPieces({ sessionId: 'lead', scope, links: [],
            items: { refs: linkedRefs, linkedRefs, items, complete: true, settled: true } }),
        workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        describeAgentStatus: entry => entry.status, describeProgress: () => '',
    });
    const keys = projectWorkTasksToSave({ sessionId: 'lead', projection, readRunIntent: () => 'delegate' }).parts.map(part => part.key);
    expect.soft(keys).not.toContain('session:returned-session');
    expect.soft(keys).not.toContain('run:saved-run');
    expect(keys).toEqual(expect.arrayContaining(['agent:new-native', 'agent:returned-native', 'agent:working-native', 'session:assigned-session']));
});
