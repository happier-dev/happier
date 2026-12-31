import 'fake-indexeddb/auto';
import { digestTodoWorkerSessionIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { afterEach, expect, it, vi } from 'vitest';

import { TaskResourceV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

afterEach(async () => {
    standardCleanup();
    await homes.reset();
});

const taskId = 'review-task';

async function openPage(ownerAccountId: string, group = false) {
    const accountId = 'sam';
    const serverUrl = 'https://former-task-session.test';
    const serverId = await homes.addHome({ name: 'Task Home', serverUrl, accountId, currentAccount: true });
    const path = `/v1/tasks/${ownerAccountId}/${taskId}`;
    homes.answer(serverId, path, { body: TaskResourceV1Schema.parse({
        ownerAccountId, taskId, version: 7, access: ownerAccountId === accountId ? 'owner' : 'edit', encryptionMode: 'plain', encryptedDataKey: null,
        content: { t: 'plain', v: { id: taskId, title: 'Review', done: false, createdAt: 1, updatedAt: 2, state: 'started',
            formerWorkers: ['left', 'working', 'somebody-elses'].map(digestTodoWorkerSessionIdV1),
            ...(group ? { group: true, assignee: { kind: 'session', sessionId: 'working' } } : { attemptBinding: { sessionId: 'working' } }) } },
    }) });
    const { useFormerTaskSessions } = await import('./useFormerTaskSessions');
    const taskRef = { scope: { serverId, accountId }, ownerAccountId, taskId };
    const props = (linkedSessionIds: readonly string[], claimSessionId?: string) => ({ taskRef, linkedSessionIds, claimSessionId });
    return { props, page: (initialProps: ReturnType<typeof props>) => renderHook(useFormerTaskSessions, { initialProps }),
        reads: () => homes.requests.filter(request => new URL(request.path, serverUrl).pathname === path).length };
}

it.each(['nora', 'sam'])('finds once the linked Session that worked on a Task of %s before', async ownerAccountId => {
    const { props, page, reads } = await openPage(ownerAccountId);
    const linked = ['origin', 'left', 'working'];
    const opened = await page(props(linked, 'working'));
    await vi.waitFor(() => expect(opened.getCurrent()).toEqual(['left']));
    await opened.rerender(props([...linked], 'working'));
    await opened.rerender(props([...linked, 'another'], 'working'));
    expect(opened.getCurrent()).toEqual(['left']);
    expect(reads()).toBe(1);
});

it('makes no read of its own for a Task without another linked Session', async () => {
    const { props, page, reads } = await openPage('nora');
    const opened = await page(props([]));
    await opened.rerender(props(['working'], 'working'));
    expect(opened.getCurrent()).toEqual([]);
    expect(reads()).toBe(0);
});

it('keeps the active saved job lead out of former Sessions', async () => {
    const { props, page } = await openPage('sam', true);
    const opened = await page(props(['left', 'working']));
    await vi.waitFor(() => expect(opened.getCurrent()).toEqual(['left']));
});
