// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { expect, it } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { PluginUiPresentationHostProviderInternal, useOptionalPluginUiPresentationHost } from '../../../../../../plugin-ui/src/presentationHost/context.js';
import { INTERNAL_TASK_DRAFT_V1, getInternalTask, type TaskList } from '../../../internalTasks/source.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../../internalTasks/identity.js';
import type { TriageDataActionContext } from '../../../actions/dataContext.js';
import { useTriageJob } from './useTriageJob.js';
import { canStartTriageJobPiece } from './useTriageJobStart.js';
import { useTriageTaskInventory } from './useTriageTaskInventory.js';
import { useTriageJobEdits } from './useTriageJobEdits.js';
import { TriageJobStory } from './useJobStory.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('shows the local job before an outside check and refreshes the wait on Recheck', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 0 } as const;
  const piece = { ...root, id: 'piece', parentId: 'job', blockedBy: [
    { source: { pluginId: 'happier.github', localId: 'issues' }, kindId: 'issue', collisionScope: 'github.com/example/repo', entryId: '17' },
  ], readiness: { ready: false, reason: 'blocker_unreadable' } } satisfies TaskList['todos'][number];
  const list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [{ ...root, group: true }, piece] };
  let current!: ReturnType<typeof useTriageJob>;
  let resolveOutside!: (result: TaskList) => void;
  const requests: unknown[] = [];
  function Probe() {
    current = useTriageJob({ entryRef, inventory: useTriageTaskInventory('job') });
    return null;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'late-outside-facts' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <Probe />),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { executeAction: async ({ input }) => {
      requests.push(input);
      if (typeof input === 'object' && input !== null && 'includeAutomationReadiness' in input) {
        return await new Promise<TaskList>(resolve => { resolveOutside = resolve; });
      }
      return { ...list };
    } },
  }); });
  const explicit = { descendantsOf: { taskId: 'job', ownerAccountId: 'owner' }, includeAutomationReadiness: true };
  try {
    expect(requests).toEqual([{}, explicit]);
    expect(current.model?.pieces[0]?.readiness).toEqual({ ready: false, reason: 'blocker_unreadable' });
    await act(async () => resolveOutside({ ...list, todos: [{ ...piece, readiness: { ready: true } }] }));
    expect(current.model?.pieces[0]?.readiness).toEqual({ ready: true });

    await act(async () => current.retry?.());
    expect(requests).toEqual([{}, explicit, {}, explicit]);
    expect(current.model?.pieces[0]?.readiness).toEqual({ ready: false, reason: 'blocker_unreadable' });
    await act(async () => resolveOutside({ ...list, todos: [{ ...piece, readiness: { ready: false, reason: 'blocker_not_terminal' } }] }));
    expect(current.model?.pieces[0]?.readiness).toEqual({ ready: false, reason: 'blocker_not_terminal' });
  } finally { await act(async () => { await fixture.dispose(); }); }
});

it('offers Start only for the exact unfinished Workflow claim on a stopped Job', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1 } as const;
  const piece = { ...root, state: 'started', parentId: 'job', claimedAt: 2,
    attemptBinding: { sessionId: 'worker', runId: 'workflow-run' },
    readiness: { ready: false, reason: 'task_claimed' } } as const;
  const list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
    { ...root, group: true }, { ...piece, id: 'unfinished' }, { ...piece, id: 'already-returned' },
    { ...piece, id: 'waiting', readiness: { ready: false, reason: 'blocker_not_terminal' } },
  ] };
  let current!: ReturnType<typeof useTriageJob>;
  function Probe() {
    current = useTriageJob({ entryRef, inventory: useTriageTaskInventory('job') });
    return null;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'cold-stopped-workflow' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <Probe />),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      executeAction: async () => list,
      watchSession: () => undefined,
      readSession: ({ sessionId, taskClaimRunIds }) => ({
        sessionId, lifecycle: 'cancelled', runtime: 'idle', operational: 'ready',
        workStatus: { state: 'stopped', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Stopped' },
        pendingPermissions: [],
        ...(taskClaimRunIds?.includes('workflow-run') ? { taskClaimFacts: {
          terminalWorkflowRuns: [{ runId: 'workflow-run', undoneTaskIds: ['unfinished', 'waiting'] }],
        } } : {}),
      }),
    },
  }); });
  try {
    const pieces = current.model?.pieces ?? [];
    expect(pieces.every(item => item.group === 'stopped')).toBe(true);
    expect(Object.fromEntries(pieces.map(item => [item.ref.entryId, canStartTriageJobPiece(item)]))).toEqual({
      unfinished: true, 'already-returned': false, waiting: false,
    });
  } finally { await act(async () => { await fixture.dispose(); }); }
});

it('shows the saved Workflow pieces separately in the Job rows', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, version: 1 } as const;
  const piece = { ...root, state: 'started', parentId: 'job', claimedAt: 2,
    attemptBinding: { sessionId: 'worker', runId: 'run' }, readiness: { ready: false, reason: 'task_claimed' } } as const;
  const list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
    { ...root, group: true }, { ...piece, id: 'write', title: 'Write draft' },
    { ...piece, id: 'verify', title: 'Verify draft' }, { ...piece, id: 'review', title: 'Review draft' },
  ] };
  let read!: ReturnType<typeof useTriageJob>;
  function Probe() {
    read = useTriageJob({ entryRef, inventory: useTriageTaskInventory('job') });
    return <TriageJobStory entryRef={entryRef} sourceInstanceId="internal" read={read} canEdit={false} onApplied={async () => {}}>
      {story => story?.subTasks}
    </TriageJobStory>;
  }
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'workflow-piece-rows' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: defineUiSurface(() => <Probe />),
    surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      executeAction: async () => list,
      watchSession: () => undefined,
      readSession: ({ sessionId, taskClaimRunIds }) => ({
        sessionId, lifecycle: 'active', runtime: 'working', operational: 'working',
        workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral', attentionType: null, word: 'Working' },
        pendingPermissions: [],
        ...(taskClaimRunIds?.includes('run') ? { taskClaimFacts: { workflowPieces: [
          { runId: 'run', taskId: 'write', state: 'working' },
          { runId: 'run', taskId: 'verify', state: 'waiting' },
          { runId: 'run', taskId: 'review', state: 'needs_you' },
        ] } } : {}),
      }),
    },
  }); });
  try {
    expect(document.body.textContent).toContain('Write draft');
    expect(document.body.textContent).toContain('Verify draft');
    expect(document.body.textContent).toContain('Review draft');
    expect(read.model?.pieces.map(row => [row.ref.entryId, row.group])).toEqual([
      ['write', 'working'], ['verify', 'waiting'], ['review', 'needs_you'],
    ]);
  } finally { await act(async () => { await fixture.dispose(); }); }
});

it('follows the new worker after handover and silences linked Sessions after the return', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, readiness: { ready: true } } as const;
  const assignee = { kind: 'session', sessionId: 'busy' } as const;
  const former = { former: { title: 'Earlier attempt', linkedAt: 1 } };
  let returned = false;
  const piece = { ...root, id: 'taken', parentId: 'job', state: 'started' as const, assignee,
    attemptBinding: { sessionId: 'busy' }, claimedAt: 2, linkedSessions: former };
  let list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
    { ...root, group: true }, piece, { ...root, id: 'given', parentId: 'job', assignee },
  ] };
  let changed: Parameters<PluginUiDataClient['watchAccountData']>[1] | undefined;
  let current: ReturnType<typeof useTriageJob>;
  function Probe() {
    const inventory = useTriageTaskInventory('job');
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
    current = useTriageJob({ entryRef, inventory });
    return <TriageJobStory entryRef={entryRef} sourceInstanceId="internal" read={current}
      canEdit={false} onApplied={async () => {}}>
      {job => job?.top}
    </TriageJobStory>;
  }
  const dataClient = { async watchAccountData(_selection, listener) {
    changed = listener;
    return { dispose() {} };
  } } satisfies Pick<PluginUiDataClient, 'watchAccountData'>;
  const surface = defineUiSurface(() => <Probe />);
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'job-assigned' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: renderContext => React.cloneElement(surface({ ...renderContext, activity: { active: true } }) as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
      { dataClient: dataClient as PluginUiDataClient }),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      readSession: ({ sessionId }) => (sessionId === 'former' || (returned && (sessionId === 'busy' || sessionId === 'manual')))
        ? { sessionId, agent: { agentId: 'codex', displayName: 'Codex' }, lifecycle: 'active',
          runtime: 'waiting', operational: 'permission_required', workStatus: { state: 'permission_required', bucket: 'needs_you',
            tone: 'attention', attentionType: 'approval', word: 'Permission required' },
          pendingPermissions: [{ requestId: 'permission', toolName: 'Bash', summary: 'Check the migration', answers: ['allowOnce'] }] }
        : sessionId === 'busy'
          ? { sessionId, agent: { agentId: 'pi', displayName: 'Pi' }, lifecycle: 'active',
            runtime: 'working', operational: 'working', workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral',
              attentionType: null, word: 'Working' }, pendingPermissions: [] }
          : { sessionId, agent: { agentId: 'pi', displayName: 'Pi' }, lifecycle: 'active',
            runtime: 'idle', operational: 'ready', workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral',
              attentionType: null, word: 'Ready' }, pendingPermissions: [] },
      watchSession: () => undefined,
      executeAction: async () => list,
    },
  }); });
  try {
    const pieces = current!.model!.pieces;
    expect(pieces.map(piece => [piece.ref.entryId, piece.group])).toEqual([['taken', 'working'], ['given', 'can_start']]);
    expect(current!.activity.get(pieces[0]!.key)).toMatchObject({ sessionId: 'busy', agentId: 'pi', questionWaiting: false });
    expect(current!.activity.get(pieces[1]!.key)).toMatchObject({ sessionId: 'busy', agentId: 'pi' });

    returned = true;
    const returnedPiece = { ...root, id: 'taken', parentId: 'job', state: 'ready_for_review' as const, assignee,
      lastReturned: { by: { sessionId: 'busy' }, version: 1 },
      linkedSessions: { ...former, busy: { title: 'Returned attempt', linkedAt: 2 } },
    };
    list = { ...list, todos: [list.todos[0]!, returnedPiece, list.todos[2]!] };
    await act(async () => { changed?.({ kind: 'internalTasks' } as Parameters<NonNullable<typeof changed>>[0]); });
    await act(async () => { fixture.invalidateSession('busy', `sha256:${'1'.repeat(64)}`); });
    expect(current!.model!.pieces[0]!.group).toBe('ready_for_review');
    // The row still says who brought it back, but not what that Session does now.
    expect(current!.activity.get(pieces[0]!.key)).toEqual({ sessionId: 'busy', agentId: 'codex', agentName: 'Codex', brandPluginId: undefined });
    expect(document.querySelector('[data-testid="triage-job-top"]')?.textContent).toContain('1 ready for review');

    list = { ...list, todos: [list.todos[0]!, { ...returnedPiece, linkedSessions: {
      ...returnedPiece.linkedSessions, manual: { title: 'Manually linked work', linkedAt: 3 },
    } }, list.todos[2]!] };
    await act(async () => { changed?.({ kind: 'internalTasks' } as Parameters<NonNullable<typeof changed>>[0]); });
    expect(current!.model!.pieces[0]!.group).toBe('ready_for_review');
    expect(current!.activity.get(pieces[0]!.key)).toMatchObject({ sessionId: 'busy' });
    expect(current!.activity.get(pieces[0]!.key)?.questionWaiting).toBeUndefined();
    expect(document.querySelector('[data-testid="triage-job-top"]')?.textContent).toContain('1 ready for review');
  } finally { await act(async () => { await fixture.dispose(); }); }
});

it.each([
  ['alone', undefined, 1],
  ['on a Task that says so itself', { sessionId: 'lead' }, 1],
  ['beside a Task of another agent', { sessionId: 'worker' }, 2],
] as const)('counts a lead Session that waits for the person once: %s', async (_name, attemptBinding, expected) => {
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, readiness: { ready: true } } as const;
  const list: TaskList = { status: 'ok', scope: { serverId: 'home', accountId: 'owner' }, undoneOrder: [], completedOrder: [], todos: [
    { ...root, group: true, savedLeadSessionId: 'lead' },
    { ...root, id: 'piece', parentId: 'job', ...(attemptBinding === undefined ? {} : { state: 'started' as const, attemptBinding, claimedAt: 2 }) },
  ] };
  function Probe() {
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
    const read = useTriageJob({ entryRef, inventory: useTriageTaskInventory('job') });
    return <TriageJobStory entryRef={entryRef} sourceInstanceId="internal" read={read} canEdit={false} onApplied={async () => {}}>
      {job => job?.top}
    </TriageJobStory>;
  }
  const surface = defineUiSurface(() => <Probe />);
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'job-lead' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: renderContext => React.cloneElement(surface({ ...renderContext, activity: { active: true } }) as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
      { dataClient: { watchAccountData: async () => ({ dispose() {} }) } as unknown as PluginUiDataClient }),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      readSession: ({ sessionId }) => ({ sessionId, agent: { agentId: 'codex', displayName: 'Codex' }, lifecycle: 'active',
        runtime: 'waiting', operational: 'permission_required', workStatus: { state: 'permission_required', bucket: 'needs_you',
          tone: 'attention', attentionType: 'approval', word: 'Permission required' },
        pendingPermissions: [{ requestId: 'permission', toolName: 'Bash', summary: 'Check the migration', answers: ['allowOnce'] }] }),
      watchSession: () => undefined,
      executeAction: async () => list,
    },
  }); });
  try {
    expect(document.querySelector('[data-testid="triage-job-top"]')?.textContent).toContain(expected === 1 ? '1 needs you' : `${expected} need you`);
  } finally { await act(async () => { await fixture.dispose(); }); }
});

it('stops a claimed piece after the Session turn settles and keeps working while helpers run', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, readiness: { ready: true } } as const;
  const taken = (id: string, sessionId: string) => ({ ...root, id, parentId: 'job', state: 'started' as const,
    attemptBinding: { sessionId, runId: `run-${id}` }, claimedAt: 2, linkedSessions: { rested: { title: 'Linked', linkedAt: 1 } } });
  const list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
    { ...root, group: true }, taken('back', 'rested'), taken('leads', 'leading'), taken('away', 'asleep'), taken('held', 'limited'), taken('told', 'ended'),
    { ...taken('alone', 'ended'), linkedSessions: {} },
  ] };
  // An unread answer whose turn completed; the same while its own helpers still work; a computer that sleeps; a usage limit;
  // one that was stopped while a message to it still waited, which is no question to the person.
  const status = { rested: ['finished_unseen', 'finished', true], leading: ['finished_unseen', 'finished', false],
    asleep: ['disconnected', 'offline', false], limited: ['usage_limited', 'idle', false],
    ended: ['archived', 'idle', false] } as const;
  let finishWatch!: () => void;
  let finishRead!: () => void;
  const watchPending = new Promise<void>(resolve => { finishWatch = resolve; });
  const readPending = new Promise<void>(resolve => { finishRead = resolve; });
  let current: ReturnType<typeof useTriageJob>;
  function Probe() {
    const inventory = useTriageTaskInventory('job');
    current = useTriageJob({ entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') }, inventory });
    return null;
  }
  const dataClient = { async watchAccountData() { return { dispose() {} }; } } satisfies Pick<PluginUiDataClient, 'watchAccountData'>;
  const surface = defineUiSurface(() => <Probe />);
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'job-came-back' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: renderContext => React.cloneElement(surface({ ...renderContext, activity: { active: true } }) as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
      { dataClient: dataClient as PluginUiDataClient }),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      readSession: async ({ sessionId, includeArchivedStop }) => {
        if (sessionId === 'rested') await readPending;
        const [state, bucket, settled] = status[sessionId as keyof typeof status];
        return { sessionId, agent: { agentId: 'codex', displayName: 'Codex' },
          ...(sessionId === 'ended' ? { lifecycle: 'archived', runtime: 'offline', operational: 'pending_input' }
            : { lifecycle: 'active', runtime: 'idle', operational: 'ready' }),
          ...(sessionId === 'ended' && includeArchivedStop ? { archivedStopWord: 'Stopped' } : {}),
          workStatus: { state, bucket, tone: 'neutral', attentionType: null, word: '' }, ...(settled ? { settled: true } : {}), pendingPermissions: [] };
      },
      watchSession: ({ sessionId }) => sessionId === 'rested' ? watchPending : undefined,
      executeAction: async () => list,
    },
  }); });
  try {
    expect(current!.model!.pieces.find(piece => piece.ref.entryId === 'back')).toMatchObject({ group: 'waiting', sessionLoading: true });
    await act(async () => { finishRead(); });
    expect(current!.model!.pieces.map(piece => [piece.ref.entryId, piece.group]))
      .toEqual([['back', 'stopped'], ['leads', 'working'], ['away', 'working'], ['held', 'waiting'], ['told', 'stopped'], ['alone', 'stopped']]);
  } finally { await act(async () => { finishRead(); finishWatch(); await fixture.dispose(); }); }
});

it('uses the real source child evidence, reads once on presentation, and retains the graph until a pushed refresh settles', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('phase') };
  const sourceInstanceId = '6a741117-c35d-47ee-9060-efb56c6ea275';
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } as const;
  const phase = { ...root, id: 'phase', parentId: 'job', group: true as const };
  const sibling = { ...phase, id: 'sibling' };
  const links = { session: { title: 'Linked', linkedAt: 1 } };
  const piece = { ...root, id: 'piece', parentId: 'phase', title: 'Before', version: 3, linkedSessions: links };
  const completed = { ...piece, id: 'completed', done: true, state: 'completed' as const };
  const list: TaskList = { status: 'ok', scope, todos: [{ ...root, group: true }, phase, sibling, piece, completed], undoneOrder: [], completedOrder: [] };
  const source = await getInternalTask({
    v: 1, instance: { ...INTERNAL_TASK_DRAFT_V1, v: 1, instance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId } },
    localRef: entryRef,
  }, {
    accountScope: scope, signal: new AbortController().signal,
    services: { actions: { execute: async (id: string) => id === 'tasks.internal.read'
      ? { status: 'applied', scope, todo: phase } : { ...list, todos: [piece] } } },
  } as unknown as TriageDataActionContext);
  if (source.kind !== 'present') throw new Error('Expected the real Task source to find the job');
  const hasChildren = Boolean(source.snapshot.relations?.children?.entries?.length);
  expect(hasChildren).toBe(true);

  let listener: Parameters<PluginUiDataClient['watchAccountData']>[1] | undefined;
  let current: ReturnType<typeof useTriageJob>;
  let edits: ReturnType<typeof useTriageJobEdits>;
  const refused = { kind: 'refused', reason: 'task_version_conflict' } as const;
  let resolveRefresh!: (value: TaskList) => void;
  let reads = 0;
  let rereads = 0;
  let reorderResult: { status: 'applied' } | { status: 'refused' | 'unknown'; reason: string } | { status: 'unavailable' } = { status: 'applied' };
  const sessionReads: string[] = [];
  let setOpen!: (open: boolean) => void;
  let setPresented!: (open: boolean) => void;
  function Probe() {
    const [open, changeOpen] = React.useState(false);
    const [presented, changePresented] = React.useState(true);
    setOpen = changeOpen;
    setPresented = changePresented;
    const inventory = useTriageTaskInventory(open && hasChildren ? entryRef.entryId : null, presented);
    current = useTriageJob({ entryRef, inventory, presented });
    edits = useTriageJobEdits(current.parent, sourceInstanceId, async () => { rereads += 1; });
    return null;
  }
  const dataClient = { async watchAccountData(selection, next) {
    expect(selection).toEqual({ kind: 'internalTasks' });
    listener = next;
    return { dispose() { listener = undefined; } };
  } } satisfies Pick<PluginUiDataClient, 'watchAccountData'>;
  const surface = defineUiSurface(() => <Probe />);
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'job-composed' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: renderContext => React.cloneElement(surface({ ...renderContext, activity: { active: true } }) as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
      { dataClient: dataClient as PluginUiDataClient }),
    surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { readSession({ sessionId }) {
      sessionReads.push(sessionId);
      return { sessionId, agent: { agentId: 'codex', displayName: 'Codex' }, lifecycle: 'failed',
        runtime: 'idle', operational: 'failed', workStatus: { state: 'failed', bucket: 'needs_you', tone: 'danger',
          attentionType: null, word: 'Failed' }, pendingPermissions: [] };
    }, async executeAction({ action, input }) {
      if (action === 'tasks.internal.reorder') {
        expect(input).toEqual({ scope, sourceId: 'phase', position: { anchorId: 'sibling', placement: 'after' } });
        return reorderResult;
      }
      if (action === 'tasks/edit-v1') {
        expect(input).toMatchObject({ entryRef: { entryId: 'piece' }, expectedVersion: 3, fields: { parent: { entryId: 'job' } } });
        return refused;
      }
      expect(action).toBe('tasks.internal.list');
      reads += 1;
      return reads === 1 ? list : await new Promise<TaskList>(resolve => { resolveRefresh = resolve; });
    } },
  }); });
  try {
    expect(reads).toBe(0);
    await act(async () => { setOpen(true); });
    expect(reads).toBe(1);
    const before = current!.model;
    expect(before?.pieces[0]?.title).toBe('Before');
    expect(sessionReads).toEqual(['session']);
    expect(current!.activity.get(before!.pieces[0]!.key)).toMatchObject({ sessionId: 'session', agentId: 'codex', lastAttempt: 'failed' });
    expect(current!.activity.get(before!.pieces[1]!.key)?.lastAttempt).toBeUndefined();
    expect(before!.pieces[0]!.group).toBe('failed');
    expect(before!.pieces[1]!.group).toBe('done');
    expect(current!.parent?.phases.map(item => item.task?.ref.entryId)).toEqual(['phase', 'sibling']);
    expect(current!.path.map(item => item.ref.entryId)).toEqual(['job']);
    await act(async () => {
      const job = current!.parent!;
      expect(await edits!.movePiece(before!.pieces[0]!, job.root)).toEqual(refused);
      const place = () => edits!.placePhase!(job.phases[0]!.task!, job.phases[1]!.task!, 'after');
      expect(await place()).toMatchObject({ status: 'applied' });
      reorderResult = { status: 'refused', reason: 'task_order_anchor_not_found' };
      expect(await place()).toEqual({ kind: 'refused', reason: 'task_order_anchor_not_found' });
      reorderResult = { status: 'unavailable' };
      expect(await place()).toMatchObject({ kind: 'failed' });
      reorderResult = { status: 'unknown', reason: 'server_unreachable' };
      expect(await place()).toMatchObject({ kind: 'uncertain', failure: { code: 'server_unreachable' } });
      expect(rereads).toBe(1);
    });
    await act(async () => { listener?.({ kind: 'internalTasks' } as Parameters<NonNullable<typeof listener>>[0]); });
    expect(reads).toBe(2);
    expect(current!.model).toBe(before);
    await act(async () => { resolveRefresh({ ...list, todos: list.todos.map(task => task.id === piece.id ? { ...piece, title: 'After' } : task) }); });
    expect(current!.model?.pieces[0]?.title).toBe('After');
    await act(async () => { setPresented(false); });
    expect(listener).toBeUndefined();
    expect(reads).toBe(2);
  } finally {
    await act(async () => { await fixture.dispose(); });
  }
});

it.each([
  [['payment'], 'active', ['needs_you', 'working', 'working']],
  [['payment', 'basket'], 'active', ['needs_you', 'needs_you', 'working']],
  [['missing'], 'active', ['needs_you', 'needs_you', 'needs_you']],
  [undefined, 'active', ['needs_you', 'needs_you', 'needs_you']],
  [['payment'], 'failed', ['needs_you', 'failed', 'failed']],
] as const)('counts Task questions from a shared Session (%j, %s)', async (taskIds, lifecycle, groups) => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const root = { id: 'job', title: 'Checkout', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, readiness: { ready: true } } as const;
  const list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
    { ...root, group: true, savedLeadSessionId: 'worker' },
    ...['payment', 'basket', 'delivery'].map(id => ({
      ...root, id, parentId: 'job', state: 'started' as const, attemptBinding: { sessionId: 'worker' }, claimedAt: 2,
    })),
  ] };
  let current: ReturnType<typeof useTriageJob>;
  function Probe() {
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
    current = useTriageJob({ entryRef, inventory: useTriageTaskInventory('job') });
    return null;
  }
  const surface = defineUiSurface(() => <Probe />);
  let fixture!: PluginUiTestkit;
  const taskClaimFacts = { questionPending: true as const,
    ...(taskIds === undefined ? {} : { questionTaskAddresses: taskIds.map(taskId => ({ taskId, ownerAccountId: 'owner' })) }) };
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'job-task-questions' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: renderContext => surface({ ...renderContext, activity: { active: true } }),
    surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      readSession: ({ sessionId }) => ({
        sessionId, lifecycle, runtime: lifecycle === 'active' ? 'working' : 'idle', operational: 'action_required',
        workStatus: { state: 'action_required', bucket: 'needs_you', tone: 'attention', attentionType: 'decision', word: 'Needs you' },
        pendingPermissions: [], taskClaimFacts,
      }),
      watchSession: () => undefined,
      executeAction: async () => list,
    },
  }); });
  try {
    expect(current!.model?.pieces.map(piece => piece.group)).toEqual(groups);
  } finally { await act(async () => { await fixture.dispose(); }); }
});

it('draws a Bot’s own face on the piece its Session works on, and the agent’s mark on any other', async () => {
  const scope = { serverId: 'home', accountId: 'owner' };
  const root = { id: 'job', title: 'Job', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, readiness: { ready: true } } as const;
  const worked = (id: string) => ({ ...root, id, title: id, parentId: 'job', state: 'started' as const,
    assignee: { kind: 'session' as const, sessionId: id }, attemptBinding: { sessionId: id }, claimedAt: 2 });
  const list: TaskList = { status: 'ok', scope, undoneOrder: [], completedOrder: [], todos: [
    { ...root, group: true }, worked('bot'), worked('plain'),
  ] };
  // The App knows which Session is a Bot; for any other it draws what the page hands it.
  function BotHost({ children }: React.PropsWithChildren) {
    const host = useOptionalPluginUiPresentationHost()!;
    return <PluginUiPresentationHostProviderInternal host={{ ...host,
      renderBotFace: props => props.sessionId === 'bot' ? <span data-face="Market Bot" />
        : <span data-mark={props.sessionId}>{props.fallback}</span>,
    }}>{children}</PluginUiPresentationHostProviderInternal>;
  }
  function Page() {
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('job') };
    const read = useTriageJob({ entryRef, inventory: useTriageTaskInventory('job') });
    return <BotHost><TriageJobStory entryRef={entryRef} sourceInstanceId="internal" read={read} canEdit={false} onApplied={async () => {}}>
      {story => story?.subTasks}
    </TriageJobStory></BotHost>;
  }
  const brand = { pluginId: 'happier.agent.codex' };
  const surface = defineUiSurface(() => <Page />);
  const dataClient = { async watchAccountData() { return { dispose() {} }; } } satisfies Pick<PluginUiDataClient, 'watchAccountData'>;
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job', mountNonce: 'job-bot-face' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: renderContext => React.cloneElement(surface({ ...renderContext, activity: { active: true } }) as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
      { dataClient: dataClient as PluginUiDataClient }),
    surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      readSession: ({ sessionId }) => ({ sessionId, agent: { agentId: 'codex', displayName: 'Codex', brand }, lifecycle: 'active',
        runtime: 'working', operational: 'working', workStatus: { state: 'thinking', bucket: 'working', tone: 'neutral',
          attentionType: null, word: 'Working' }, pendingPermissions: [] }),
      watchSession: () => undefined,
      executeAction: async () => list,
    },
  }); });
  try {
    expect(document.querySelectorAll('[data-face="Market Bot"]')).toHaveLength(1);
    expect(document.querySelector('[data-mark="plain"]')?.childElementCount).toBe(1);
  } finally { await act(async () => { await fixture.dispose(); }); }
});
