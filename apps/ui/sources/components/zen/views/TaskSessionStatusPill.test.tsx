import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { bindTodoClaimV1, createTodoItemV1, transitionTodoClaimV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { StatusPill } from '@/components/ui/status/StatusPill';
import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { storage } from '@/sync/domains/state/storage';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { TaskSessionStatusPill, TaskStatusPill } from './TaskSessionStatusPill';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

it('shows the current worker after handover and keeps former and manually linked workers’ questions on their Sessions after return', async () => {
    const accountId = 'zen-task-owner';
    const serverId = await homes.addHome({ name: 'Zen Home', serverUrl: 'https://zen-status.test', accountId, currentAccount: true });
    const first = { sessionId: 'earlier-session' };
    const next = { sessionId: 'current-session' };
    const manual = { serverId, accountId, sessionId: 'manual-session' };
    const now = Date.now();
    const waiting = createSessionListRenderableSessionFixture({
        id: first.sessionId, active: true, activeAt: now, updatedAt: now,
        hasPendingPermissionRequests: true, pendingRequestObservedAt: now,
    });
    const working = createSessionListRenderableSessionFixture({
        id: next.sessionId, active: true, activeAt: now, updatedAt: now,
        latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now, thinking: true, thinkingAt: now,
    });
    const returnerAsking = { ...waiting, id: next.sessionId };
    const manualAsking = { ...waiting, id: manual.sessionId };
    const original = storage.getState();
    const priorHome = getAppliedActiveServerSnapshot();
    const priorAvailable = isAppliedActiveServerRuntimeAvailable();
    onTestFinished(() => {
        storage.setState(original);
        publishAppliedActiveServerSnapshot(priorHome, priorAvailable);
    });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId } });
    storage.getState().applyServerScopedSessionListRows(serverId, [waiting, working], { source: 'ordinary', mode: 'replace' });
    const started = bindTodoClaimV1(createTodoItemV1({ id: 'task', title: 'Review changes' }, now - 2), first, now - 1);
    const handover = transitionTodoClaimV1(started, 'started', { kind: 'take', replaceAttempt: first }, next,
        { ready: false, reason: 'task_claimed' }, now, serverId);
    if (!handover.ok) throw new Error(handover.reason);
    expect(handover.todo.linkedSessions).toHaveProperty(first.sessionId);
    const publish = (todo: typeof started) => storage.getState().applyTodos({
        todos: { [todo.id]: todo }, undoneOrder: [todo.id], doneOrder: [], versions: {},
    });
    publish({ ...started, linkedSessions: handover.todo.linkedSessions });
    const screen = await renderScreen(<>
        <TaskStatusPill taskId={started.id} />
        <TaskSessionStatusPill link={{ serverId, accountId, ...first }} />
        <TaskSessionStatusPill link={manual} />
    </>);
    const label = () => screen.findAllByType(TaskStatusPill)[0]?.findAllByType(StatusPill)[0]?.props.label;
    await waitForHomeGovernance(() => expect(label()).toBe(describeWorkStatusBucket('needs_you')));
    await act(async () => { publish(handover.todo); });
    expect(label()).toBe(describeWorkStatusBucket('working'));

    // The next worker lets it go: the first one, which still asks, doesn't speak for the Task again.
    const released = transitionTodoClaimV1(handover.todo, 'unstarted', { kind: 'release' }, next, undefined, now, serverId);
    if (!released.ok) throw new Error(released.reason);
    await act(async () => { publish(released.todo); });
    expect(label()).toBeUndefined();
    await act(async () => { publish(handover.todo); });

    const returned = transitionTodoClaimV1(handover.todo, 'ready_for_review', { kind: 'result' }, next, undefined, now + 1, serverId);
    if (!returned.ok) throw new Error(returned.reason);
    // The Task Action writer records the settled attempt on a successful Return.
    const returnedWithLink = { ...returned.todo, settledClaim: { attempt: next },
        linkedSessions: { ...returned.todo.linkedSessions, [next.sessionId]: { title: 'Returned work', linkedAt: now + 1 } } };
    await act(async () => {
        publish(returnedWithLink);
        storage.getState().applyServerScopedSessionListRows(serverId, [waiting, returnerAsking, manualAsking], {
            source: 'ordinary', mode: 'replace',
        });
    });
    expect(label()).toBeUndefined();
    const sessionLabel = (sessionId: string) => screen.findAllByType(TaskSessionStatusPill)
        .find(node => node.props.link.sessionId === sessionId)?.findAllByType(StatusPill)[0]?.props.label;
    expect(sessionLabel(first.sessionId)).toBe(describeWorkStatusBucket('needs_you'));

    await act(async () => {
        publish({ ...returnedWithLink, linkedSessions: { ...returnedWithLink.linkedSessions,
            manual: { title: 'Hand-linked discussion', linkedAt: now, session: manual },
        } });
    });
    expect(label()).toBeUndefined();
    expect(sessionLabel(manual.sessionId)).toBe(describeWorkStatusBucket('needs_you'));
});

it.each([2, 20])('uses one live Task subscription per row and wakes only the changed row (%s rows)', async count => {
    const original = storage.getState();
    const subscribe = storageSubscriptions.subscribeStoragePaths;
    let active = 0;
    let wakes = 0;
    const spy = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        if (!paths.some(path => path[1] === 'todoState')) return subscribe(paths, listener);
        active += 1;
        const stop = subscribe(paths, event => {
            wakes += 1;
            listener(event);
        });
        return () => { active -= 1; stop(); };
    });
    const tasks = Array.from({ length: count }, (_, index) => createTodoItemV1({ id: `task-${index}`, title: 'Review' }, 1));
    const todos = Object.fromEntries(tasks.map(task => [task.id, task]));
    const publish = (next: typeof todos) => storage.getState().applyTodos({
        todos: next, undoneOrder: Object.keys(next), doneOrder: [], versions: {},
    });
    publish(todos);
    const screen = await renderScreen(<>{tasks.map(task => <TaskStatusPill key={task.id} taskId={task.id} />)}</>);
    try {
        expect(active).toBe(count);
        wakes = 0;
        await act(async () => { publish({ ...todos, unrelated: createTodoItemV1({ id: 'unrelated', title: 'Other' }, 1) }); });
        expect(wakes).toBe(0);
        const first = tasks[0]!;
        await act(async () => { publish({ ...todos, [first.id]: bindTodoClaimV1(first, { sessionId: 'worker' }, 2) }); });
        expect(wakes).toBe(1);
    } finally {
        await screen.unmount();
        spy.mockRestore();
        storage.setState(original);
    }
});
