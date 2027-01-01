import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { installSessionSubagentCommonModuleMocks } from '@/components/sessions/agents/sessionSubagentTestHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { NO_SESSION_AGENT_ACTIVITY_ATTENTION, type AgentActivityEntry } from '@/sync/domains/session/agentActivity';

import type { SessionWorkSources } from './sessionWorkSources';
import type { WorkItem } from './workProjection';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// The call that leaves for the Home.
const execute = vi.hoisted(() => vi.fn());
const line = vi.hoisted(() => vi.fn());
vi.mock('@/sync/api/session/sessionMessageInvocationApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionMessageInvocationApi')>(), persistSessionEventMessage: line }));
const onOpen = vi.fn();
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => execute,
}));
installSessionSubagentCommonModuleMocks({
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    storage: () => vi.importActual<typeof import('@/sync/domains/state/storage')>('@/sync/domains/state/storage'),
});
beforeEach(() => {
    line.mockReset().mockResolvedValue(undefined);
    execute.mockReset().mockImplementation(async (action, { fields, localId }) => ({
        ok: true, result: action === 'session.message.send' ? { status: 'accepted', localId }
            : { status: 'applied', todo: {}, ...(fields.hold === null ? { clearedHold: { at: 1, ...mine } } : {}) },
    }));
});
afterEach(async () => { await standardCleanup(); });

const writer: AgentActivityEntry = {
    id: 'writer', status: 'running', title: 'writer', kind: 'subagent', metaDetail: null, startedAtMs: null, endedAtMs: null,
    provenance: 'local', detailState: 'loaded', parentId: null, runId: null, sidechainId: null,
    subagentId: 'writer', attentionKinds: NO_SESSION_AGENT_ACTIVITY_ATTENTION,
};
type Hold = Readonly<{ by: Readonly<{ kind: 'person'; accountId: string } | { kind: 'session'; sessionId: string }>; reason?: string; taskId?: string }>;

/** One helper on "Basket", with "Prices" and "Checkout" after it, as the Task list tells it. */
async function setup(hold?: Hold) {
    const { projectWork } = await import('./workProjection');
    const { projectSessionWorkTaskPieces } = await import('./sessionWorkTaskItems');
    const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
    const { useWorkHelperPause } = await import('./WorkHelperPause');
    const { buildWorkBoardItemKeyV1 } = await import('@happier-dev/protocol/boards/workBoardV1');
    const facts = (['Basket', 'Prices', 'Checkout'] as const).map((title, index) => ({ title, state: index === 0 ? 'started' : 'unstarted',
        ...(index === 0 ? {} : { readiness: hold ? { ready: false, reason: 'on_hold', taskId: hold.taskId ?? title, hold: { at: 1, by: hold.by, ...(hold.reason ? { reason: hold.reason } : {}) } } : { ready: true } }) }));
    const linkedRefs = facts.map(({ title }) => ({ kind: 'task', pluginId: 'happier.triage', qualifiedId: { serverId: 'home', id: title } }) as const);
    const items = new Map(facts.map(({ title, ...task }, index) => [buildWorkBoardItemKeyV1(linkedRefs[index]!),
        { title, task: { address: { ownerAccountId: 'nora', taskId: title }, ...task } }]));
    const pieceSources = projectSessionWorkTaskPieces({ sessionId: 'lead', scope: { serverId: 'home', accountId: 'nora' }, items: { items, linkedRefs, scope: { serverId: 'home', accountId: 'nora' } } } as unknown as Parameters<typeof projectSessionWorkTaskPieces>[0]);
    if (!pieceSources) throw new Error('Expected linked Task pieces');
    const piecesWithWriter = pieceSources.map(source => ({ ...source, workerKeys: ['agent:writer'] }));
    const projection = projectWork({
        sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        agentEntries: [writer], pieceSources: piecesWithWriter, describeAgentStatus: entry => entry.status, describeProgress: () => '',
    });
    const sources = { sessionId: 'lead', serverId: 'home', projection, agentActivity: { subagents: [] },
        operationBinding: { scope: { serverId: 'home', accountId: 'nora' }, isCurrent: () => true } } as unknown as SessionWorkSources;
    let pause!: ReturnType<typeof useWorkHelperPause>;
    function Row() {
        pause = useWorkHelperPause(projection.agents[0]!, { name: 'writer', onOpen });
        return <>{pause.line}</>;
    }
    const screen = await renderScreen(<SessionWorkSourcesProvider value={sources}><Row /></SessionWorkSourcesProvider>);
    return { screen, pause: () => pause };
}
const lines = () => line.mock.calls.map(([{ sessionId, data }]) => [sessionId, data.sessionWorkEventV1.kind, data.sessionWorkEventV1.helpers]);
const written = () => execute.mock.calls.filter(([action]) => action === 'tasks.internal.edit').map(([action, input]) => [action, input]);
const notes = () => execute.mock.calls.filter(([action]) => action === 'session.message.send').map(([, input]) => input);
const edit = (taskId: string, hold: unknown) => ['tasks.internal.edit', { ownerAccountId: 'nora', taskId, fields: { hold } }];
const mine = { by: { kind: 'person', accountId: 'nora' } } as const;

it('holds what a helper has not begun and lets the piece it is on go through', async () => {
    const { screen, pause } = await setup();
    expect(screen.findByTestId('session-work-paused:agent:writer')).toBeNull();
    await act(async () => { pause().actions[0]!.onSelect(); });
    expect(written()).toEqual([edit('Prices', {}), edit('Checkout', {})]);
    expect(lines()).toEqual([['lead', 'paused', [{ name: 'writer' }]]]);
    expect(notes()).toEqual([]);
});

it('takes the reason from whoever paused, and allows all of it again with one press', async () => {
    const { screen, pause } = await setup(mine);
    expect(pause().paused).toBe(true);
    expect(pause().actions).toEqual([]);
    const field = () => screen.findHostByTestId('session-work-pause-reason:agent:writer')!;
    await act(async () => { field().props.onChangeText('Until Sam has read it'); });
    await act(async () => { field().props.onBlur?.({ nativeEvent: {} }); });
    expect(written()).toEqual([edit('Prices', { reason: 'Until Sam has read it' }), edit('Checkout', { reason: 'Until Sam has read it' })]);
    execute.mockClear();
    await screen.pressByTestIdAsync('session-work-allow:agent:writer');
    expect(written()).toEqual([edit('Prices', null), edit('Checkout', null)]);
    expect(lines()).toEqual([]);
    expect(notes()).toEqual([expect.objectContaining({
        sessionId: 'lead', reply: 'none', message: 'stayInCharge.allowNotice(names=writer)',
    })]);
});

it('shows the reason of somebody else without a field, and keeps the way back after a refusal', async () => {
    const { screen } = await setup({ by: { kind: 'session', sessionId: 'lead' }, reason: 'Wait for the review' });
    expect(screen.findHostByTestId('session-work-pause-reason:agent:writer')).toBeNull();
    expect(screen.getTextContent()).toContain('Wait for the review');
    execute.mockResolvedValue({ ok: true, result: { status: 'refused', reason: 'not_allowed' } });
    const before = screen.getTextContent();
    await screen.pressByTestIdAsync('session-work-allow:agent:writer');
    expect(screen.getTextContent()).not.toBe(before);
    expect(screen.findHostByTestId('session-work-allow:agent:writer')).not.toBeNull();
});

it('leaves the pause of a running Workflow to that Workflow, so its menu holds one', async () => {
    const { projectWork } = await import('./workProjection');
    const { SessionWorkSourcesProvider } = await import('./sessionWorkSources');
    const { useWorkHelperPause } = await import('./WorkHelperPause');
    const projection = projectWork({
        sessionId: 'lead', reportSessions: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
        agentEntries: [], pieceSources: [], describeAgentStatus: entry => entry.status, describeProgress: () => '',
    });
    const sources = { sessionId: 'lead', serverId: 'home', projection, agentActivity: { subagents: [] },
        operationBinding: { scope: { serverId: 'home', accountId: 'nora' }, isCurrent: () => true } } as unknown as SessionWorkSources;
    const target = { key: 'run:1', serverId: 'home', expectedAccountId: 'nora', kind: 'workflow_run', runId: 'run-1', expectedRevision: 7 } as const;
    const workflow: WorkItem = {
        key: 'run:1', kind: 'workflow_run', title: 'Photos', agentId: null, facts: [], parentKey: null, level: 0, progress: null,
        status: { state: 'running', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        open: { kind: 'workflow_run', runId: 'run-1' }, stopAddress: { leadSessionId: 'lead', target },
    };
    const actions = new Map<string, readonly string[]>();
    function Row({ item, name }: { item: WorkItem; name: string }) {
        actions.set(name, useWorkHelperPause(item, { name, onOpen }).actions.map(({ id }) => id));
        return null;
    }
    await renderScreen(<SessionWorkSourcesProvider value={sources}>
        <Row name="with" item={{ ...workflow, workflowPause: { action: 'pause', runId: 'run-1', expectedRevision: 7, workingWithinCount: 1, workingBesideCount: 0 } }} />
        <Row name="without" item={workflow} />
    </SessionWorkSourcesProvider>);
    expect(Object.fromEntries(actions)).toEqual({ with: [], without: ['pause-new'] });
});

it('leaves a pause of the whole job to the job', async () => {
    const { screen, pause } = await setup({ ...mine, taskId: 'Shop' });
    expect(pause()).toMatchObject({ paused: false, actions: [] });
    expect(screen.findHostByTestId('session-work-allow:agent:writer')).toBeNull();
});
