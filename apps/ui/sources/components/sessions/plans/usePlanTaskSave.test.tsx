import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { KvItem } from '@/sync/api/account/apiKv';

import { usePlanTaskSave } from './usePlanTaskSave';

installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

type Offer = Parameters<typeof usePlanTaskSave>[0];

async function mountHome() {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const rows = new Map<string, KvItem>();
    const kv = createAccountKvHttpFixture({ rows });
    let nextWrite: ((response: Response) => Response | Promise<Response>) | undefined;
    let lookups = 0;
    let writes = 0;
    let unavailableTaskId: string | undefined;
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://plan-save.test', accountId: 'owner', currentAccount: true }],
        async route({ url, method, path, body }) {
            if (path === '/v1/tasks') {
                if (url.searchParams.size > 0) lookups++;
                if (url.searchParams.has('selection') && unavailableTaskId) {
                    return Response.json({ selectionApplied: true, tasks: [], unavailableTasks: [{
                        ownerAccountId: 'owner', taskId: unavailableTaskId,
                        error: 'task_content_unavailable', reason: 'task_content_invalid',
                    }] });
                }
                // A Home without selected Task reads uses the existing KV transport.
                return Response.json({ tasks: [] });
            }
            const response = await kv.handleFetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
            if (response && method === 'POST' && path === '/v1/kv') {
                writes++;
                const deliver = nextWrite;
                nextWrite = undefined;
                if (deliver) return await deliver(response);
            }
            return response ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const offer: Offer = {
        serverId: served.homes.home!.id, sessionId: 'lead', source: { kind: 'plan_run', id: 'run' },
        title: 'Move the project', visible: true,
        tasks: [{ id: 'build', title: 'Build' }, { id: 'review', title: 'Review', blockedBy: ['build'] }],
    };
    return {
        offer,
        mount: (initialProps = offer) => renderHook(usePlanTaskSave, { initialProps }),
        get lookups() { return lookups; },
        get writes() { return writes; },
        taskIds: () => [...rows.keys()].filter(key => key.startsWith('todo.') && key !== 'todo.index').map(key => key.slice(5)).sort(),
        deleteTask: (id: string) => rows.delete(`todo.${id}`),
        hideTaskContent: (taskId: string) => { unavailableTaskId = taskId; },
        onNextWrite: (deliver: NonNullable<typeof nextWrite>) => { nextWrite = deliver; },
    };
}

it('returns the committed job and Task ids to Start', async () => {
    const home = await mountHome();
    const card = await home.mount();
    await act(async () => {
        const saved = await card.getCurrent().save();
        expect(saved?.tasks.map(task => task.planTaskId)).toEqual(['build', 'review']);
        expect([saved?.jobTaskId, ...saved!.tasks.map(task => task.taskId)].sort()).toEqual(home.taskIds());
    });
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(card.getCurrent().saved?.jobTaskId).toBeTruthy();
    expect(home.writes).toBe(1);
    expect(card.getCurrent().openHref).toContain(card.getCurrent().saved!.jobTaskId!);
});

it('leaves a shared Session proposal unsaved until the colleague saves it to their own list', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const ownerRows = new Map<string, KvItem>();
    const colleagueRows = new Map<string, KvItem>();
    const kv = {
        owner: createAccountKvHttpFixture({ rows: ownerRows }),
        colleague: createAccountKvHttpFixture({ rows: colleagueRows }),
    };
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://shared-plan-save.test', accountId: 'colleague', currentAccount: true }],
        async route({ accountId, url, method, path, body }) {
            if (path === '/v1/tasks') return Response.json({ tasks: [] });
            if (accountId !== 'owner' && accountId !== 'colleague') return undefined;
            return await kv[accountId].handleFetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.home!.id;
    const sessionId = 'owners-lead';
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applySessions([createSessionFixture({
        id: sessionId, serverId, ownerAccountId: 'owner', accessLevel: 'edit',
    })]);
    const card = await renderHook(usePlanTaskSave, { initialProps: {
        sessionId, serverId, source: { kind: 'plan_run', id: 'proposed-run' },
        tasks: [{ id: 'check', title: 'Check the fixtures' }], visible: true,
    } });
    expect(ownerRows.size).toBe(0);
    expect(colleagueRows.size).toBe(0);
    await act(async () => {
        const saved = await card.getCurrent().save();
        expect(saved?.tasks.map(task => task.planTaskId)).toEqual(['check']);
        expect(colleagueRows.has(`todo.${saved!.tasks[0]!.taskId}`)).toBe(true);
    });
    expect(ownerRows.size).toBe(0);
});

it.each(['lost', 'unreadable'] as const)('checks a %s commit reply without creating a second job', async reply => {
    const home = await mountHome();
    home.onNextWrite(() => {
        if (reply === 'lost') throw new TypeError('connection lost after commit');
        return new Response('unreadable', { status: 200 });
    });
    const card = await home.mount();
    await act(async () => { expect(await card.getCurrent().save()).toBeNull(); });
    expect(card.getCurrent().state.kind).toBe('unsure');
    const committed = home.taskIds();
    expect(committed).toHaveLength(3);
    await act(async () => {
        const saved = await card.getCurrent().check();
        expect([saved?.jobTaskId, ...saved!.tasks.map(task => task.taskId)].sort()).toEqual(committed);
    });
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(home.writes).toBe(1);
});

it('keeps Check save unsure when the committed Task content is unavailable', async () => {
    const home = await mountHome();
    const card = await home.mount({ ...home.offer, tasks: [{ id: 'build', title: 'Build' }] });
    home.onNextWrite(() => { throw new TypeError('connection lost after commit'); });
    await act(async () => { expect(await card.getCurrent().save()).toBeNull(); });
    expect(card.getCurrent().state.kind).toBe('unsure');

    const [taskId] = home.taskIds();
    expect(taskId).toBeTruthy();
    home.hideTaskContent(taskId!);
    await act(async () => { expect(await card.getCurrent().check()).toBeNull(); });
    expect(card.getCurrent().state.kind).toBe('unsure');
    expect(home.taskIds()).toEqual([taskId]);
    expect(home.writes).toBe(1);
});

it('a fresh card finds the same saved Tasks once when the offer becomes visible', async () => {
    const home = await mountHome();
    const first = await home.mount();
    await act(async () => { await first.getCurrent().save(); });
    const saved = first.getCurrent().saved;
    expect(saved).not.toBeNull();
    await first.unmount();

    const before = home.lookups;
    const second = await home.mount({ ...home.offer, visible: false });
    expect(second.getCurrent().state.kind).toBe('unsaved');
    expect(home.lookups).toBe(before);
    await second.rerender(home.offer);
    await vi.waitFor(() => expect(second.getCurrent().state.kind).toBe('saved'));
    expect(second.getCurrent().saved).toEqual(saved);
    await second.rerender({ ...home.offer, tasks: home.offer.tasks.map(task => ({ ...task })) });
    await second.rerender({ ...home.offer, visible: false });
    await second.rerender(home.offer);
    expect(home.lookups).toBe(before + 1);
    expect(home.writes).toBe(1);
});

it('preserves the original job when a changed offer is saved as a copy and checked after a lost reply', async () => {
    const home = await mountHome();
    const card = await home.mount();
    await act(async () => { await card.getCurrent().save(); });
    const original = home.taskIds();
    const changed = { ...home.offer, tasks: [{ ...home.offer.tasks[0]!, title: 'Rebuild' }, home.offer.tasks[1]!] };
    await card.rerender(changed);
    await vi.waitFor(() => expect(card.getCurrent().state.kind).toBe('changed'));
    home.onNextWrite(() => { throw new TypeError('copy reply lost'); });
    await act(async () => { expect(await card.getCurrent().saveAsNew()).toBeNull(); });
    expect(card.getCurrent().state.kind).toBe('unsure');
    await act(async () => {
        const copy = await card.getCurrent().check();
        expect(copy?.tasks).toHaveLength(2);
        expect(original).not.toContain(copy?.jobTaskId);
    });
    expect(card.getCurrent().state.kind).toBe('saved');
    expect(home.taskIds()).toEqual(expect.arrayContaining(original));
    expect(home.taskIds()).toHaveLength(6);
    expect(home.writes).toBe(2);
});

it('reports a deleted job without silently recreating it', async () => {
    const home = await mountHome();
    const first = await home.mount();
    await act(async () => { await first.getCurrent().save(); });
    const job = first.getCurrent().saved?.jobTaskId;
    expect(job).toBeTruthy();
    expect(home.deleteTask(job!)).toBe(true);
    await first.unmount();

    const second = await home.mount();
    await vi.waitFor(() => expect(second.getCurrent().state.kind).toBe('deleted'));
    await act(async () => { expect(await second.getCurrent().save()).toBeNull(); });
    expect(home.writes).toBe(1);
});

it('shares the pending save between two presses and writes once', async () => {
    const home = await mountHome();
    const committed = createDeferred<void>();
    const reply = createDeferred<void>();
    onTestFinished(() => reply.resolve());
    home.onNextWrite(async response => { committed.resolve(); await reply.promise; return response; });
    const card = await home.mount();
    let first!: ReturnType<ReturnType<typeof usePlanTaskSave>['save']>;
    await act(async () => {
        first = card.getCurrent().save();
        await Promise.race([committed.promise, first.then(() => { throw new Error('Save settled before the KV commit'); })]);
    });
    await act(async () => {
        const second = card.getCurrent().save();
        reply.resolve();
        const results = await Promise.all([first, second]);
        expect(results[0]).not.toBeNull();
        expect(second).toBe(first);
    });
    expect(home.writes).toBe(1);
});

it('keeps saved Tasks saved when Start is pressed while the sign-in is being replaced', async () => {
    const home = await mountHome();
    const card = await home.mount();
    await act(async () => { await card.getCurrent().save(); });
    const pressed = card.getCurrent().save;
    await act(async () => {
        const replacement = await TokenStorage.setCredentialsForServerUrlWithRollback('https://plan-save.test',
            { serverId: home.offer.serverId! },
            { token: createAccountTokenForTests('owner', { currentAccount: true, signInId: 'next-sign-in' }) });
        if (!replacement) throw new Error('Credential boundary refused replacement');
        onTestFinished(async () => { await replacement.rollback(); });
        expect(await pressed()).toBeNull();
    });
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(home.writes).toBe(1);
});

it('drops a pending answer when the offered tasks change', async () => {
    const home = await mountHome();
    const committed = createDeferred<void>();
    const reply = createDeferred<void>();
    onTestFinished(() => reply.resolve());
    home.onNextWrite(async response => { committed.resolve(); await reply.promise; return response; });
    const card = await home.mount();
    let oldSave!: ReturnType<ReturnType<typeof usePlanTaskSave>['save']>;
    await act(async () => {
        oldSave = card.getCurrent().save();
        await Promise.race([committed.promise, oldSave.then(() => { throw new Error('Save settled before the KV commit'); })]);
    });
    const replacement = { ...home.offer, tasks: [{ id: 'different', title: 'Design' }] };
    await card.rerender(replacement);
    await vi.waitFor(() => expect(card.getCurrent().state.kind).toBe('changed'));
    await act(async () => {
        reply.resolve();
        expect(await oldSave).toBeNull();
    });
    expect(card.getCurrent().state.kind).toBe('changed');
    expect(card.getCurrent().saved).toBeNull();
    expect(home.writes).toBe(1);
});

it('shows the saved mapping when a suspended transcript returns after the commit reply', async () => {
    const home = await mountHome();
    const committed = createDeferred<void>();
    const reply = createDeferred<void>();
    onTestFinished(() => reply.resolve());
    home.onNextWrite(async response => { committed.resolve(); await reply.promise; return response; });

    let card!: ReturnType<typeof usePlanTaskSave>;
    function Probe() {
        card = usePlanTaskSave(home.offer);
        return null;
    }
    let setMode!: (mode: 'visible' | 'hidden') => void;
    function Transcript() {
        const [mode, updateMode] = React.useState<'visible' | 'hidden'>('visible');
        setMode = updateMode;
        return <React.Activity mode={mode}><Probe /></React.Activity>;
    }
    await renderScreen(<Transcript />);
    await vi.waitFor(() => expect(home.lookups).toBe(1));

    let save!: ReturnType<typeof card.save>;
    await act(async () => {
        save = card.save();
        await Promise.race([committed.promise, save.then(() => { throw new Error('Save settled before the KV commit'); })]);
    });
    const beforeHide = home.lookups;
    await act(async () => { setMode('hidden'); });
    await act(async () => { reply.resolve(); await save; });
    await act(async () => { setMode('visible'); });
    expect(card.state).toEqual({ kind: 'saved', count: 2 });
    expect(card.saved?.jobTaskId).toBeTruthy();
    expect(home.lookups).toBe(beforeHide);
    expect(home.writes).toBe(1);
});
