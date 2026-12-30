import { createHash } from 'node:crypto';
import * as React from 'react';
import { SESSION_WORK_EVENT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { TaskPlanBatchRequestV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { KvItem } from '@/sync/api/account/apiKv';
import { publishActivePluginCollectionChanges } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { planSyncActionsFromChanges } from '@/sync/runtime/orchestration/changesPlanner';

import { usePlanTaskSave } from './usePlanTaskSave';

installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

type Offer = Parameters<typeof usePlanTaskSave>[0];

function encodePlain(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString('base64');
}

function readPlain(row: KvItem): { t: 'plain'; v: Record<string, unknown> } {
    return JSON.parse(Buffer.from(row.value!, 'base64').toString('utf8'));
}

async function mountHome({ versioned = false, rejectChatWrite = false } = {}) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const rows = new Map<string, KvItem>();
    const kv = createAccountKvHttpFixture({ rows });
    const chatWrites: unknown[] = [];
    const chatLookups: string[] = [];
    const chatRows = new Map<string, unknown>();
    let nextWrite: ((response: Response) => Response | Promise<Response>) | undefined;
    let nextLookup: ((response: Response) => Promise<Response>) | undefined;
    let lookups = 0;
    let writes = 0;
    let titleReads = 0;
    const batches: ReturnType<typeof TaskPlanBatchRequestV1Schema.parse>[] = [];
    let discussionTaskId: string | undefined;
    let unavailableTaskId: string | undefined;
    const routeWrite = async (response: Response | null) => {
        if (!response) throw new Error('KV write fixture did not respond');
        writes++;
        const deliver = nextWrite;
        nextWrite = undefined;
        return deliver ? await deliver(response) : response;
    };
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://plan-save.test', accountId: 'owner', currentAccount: true }],
        async route({ url, method, path, body }) {
            if (url.pathname === '/v2/sessions/lead') {
                return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'lead' })));
            }
            const transcriptPath = '/v2/sessions/lead/messages';
            if (method === 'GET' && url.pathname.startsWith(`${transcriptPath}/by-local-id/`)) {
                const localId = decodeURIComponent(url.pathname.slice(`${transcriptPath}/by-local-id/`.length));
                chatLookups.push(localId);
                const message = chatRows.get(localId);
                return message ? Response.json({ message }) : Response.json({}, { status: 404 });
            }
            if (method === 'POST' && path === transcriptPath) {
                chatWrites.push(body);
                if (rejectChatWrite) return Response.json({ error: 'unavailable' }, { status: 503 });
                if (!body || typeof body !== 'object' || !('localId' in body) || typeof body.localId !== 'string') {
                    return Response.json({ error: 'missing_local_id' }, { status: 400 });
                }
                const localId = body.localId;
                const didWrite = !chatRows.has(localId);
                if (didWrite) chatRows.set(localId, { ...body, id: localId, seq: chatRows.size + 1, createdAt: 1 });
                return Response.json({ didWrite, message: { id: localId, localId, seq: 1, createdAt: 1 } });
            }
            if (path === '/v1/tasks/batch') {
                const batch = TaskPlanBatchRequestV1Schema.parse(body);
                batches.push(batch);
                const discussing = batch.removals.find(({ taskId }) => taskId === discussionTaskId);
                if (discussing) return Response.json({ error: 'task_has_discussion', key: `todo.${discussing.taskId}` }, { status: 409 });

                // Reuse the fixture's HTTP CAS for the sealed rows returned by the real Action.
                const mutations = [
                    ...batch.writes.map(({ taskId, expectedVersion, content }) => ({
                        key: `todo.${taskId}`, version: expectedVersion, value: encodePlain(content),
                    })),
                    ...batch.removals.map(({ taskId, expectedVersion }) => ({
                        key: `todo.${taskId}`, version: expectedVersion, value: null,
                    })),
                    { key: 'todo.index', version: batch.index.expectedVersion, value: batch.index.value },
                ];
                return routeWrite(await kv.handleFetch(new URL('/v1/kv', url), {
                    method: 'POST', body: JSON.stringify({ mutations }),
                }));
            }
            if (path === '/v1/tasks') {
                if (versioned) {
                    const selection = url.searchParams.get('selection');
                    if (selection === null) titleReads++;
                    else lookups++;
                    const ids = selection === null ? null : new Set(
                        (JSON.parse(selection).tasks as { taskId: string }[]).map(({ taskId }) => taskId),
                    );
                    const tasks = [...rows.values()].flatMap(row => {
                        if (!row.key.startsWith('todo.') || row.key === 'todo.index') return [];
                        const taskId = row.key.slice('todo.'.length);
                        if (ids ? !ids.has(taskId) : taskId === unavailableTaskId) return [];
                        return [{ ownerAccountId: 'owner', taskId, access: 'owner', encryptionMode: 'plain',
                            encryptedDataKey: null, version: row.version, content: readPlain(row) }];
                    });
                    const response = Response.json({ tasks, ...(ids && { selectionApplied: true }) });
                    if (selection !== null && nextLookup) {
                        const deliver = nextLookup;
                        nextLookup = undefined;
                        return deliver(response);
                    }
                    return response;
                }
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
                return routeWrite(response);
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
        get titleReads() { return titleReads; },
        batches, chatWrites, chatRows, chatLookups,
        discuss: (id: string) => { discussionTaskId = id; },
        editTitle: (id: string, title: string) => {
            const row = rows.get(`todo.${id}`)!;
            const envelope = readPlain(row);
            rows.set(row.key, { ...row, version: row.version + 1, value: encodePlain({ ...envelope, v: { ...envelope.v, title } }) });
        },
        clearVersionBaseline: () => {
            const row = rows.get('todo.index')!;
            const envelope = readPlain(row);
            delete envelope.v.savedPlans;
            rows.set(row.key, { ...row, value: encodePlain(envelope) });
        },
        taskIds: () => [...rows.keys()].filter(key => key.startsWith('todo.') && key !== 'todo.index').map(key => key.slice(5)).sort(),
        deleteTask: (id: string) => rows.delete(`todo.${id}`),
        hideTaskContent: (taskId: string) => { unavailableTaskId = taskId; },
        onNextWrite: (deliver: NonNullable<typeof nextWrite>) => { nextWrite = deliver; },
        onNextLookup: (deliver: NonNullable<typeof nextLookup>) => { nextLookup = deliver; },
        pushTaskChange: (cursor: number, taskId = 'elsewhere') => {
            const changes = [{ kind: 'kv' as const, cursor, entityId: 'self', changedAt: cursor,
                hint: { keys: [`todo.${taskId}`, 'todo.index'] } }];
            publishActivePluginCollectionChanges(changes, planSyncActionsFromChanges(changes).kv,
                { serverId: served.homes.home!.id, accountId: 'owner' });
        },
    };
}

it('shows Tasks saved on another open device with one lookup for its change', async () => {
    const home = await mountHome({ versioned: true });
    const reader = await home.mount();
    const writer = await home.mount({ ...home.offer, visible: false });
    await vi.waitFor(() => expect(home.lookups).toBe(1));
    expect(reader.getCurrent().state.kind).toBe('unsaved');
    await act(async () => { expect(await writer.getCurrent().save()).not.toBeNull(); });

    const before = home.lookups;
    await act(async () => home.pushTaskChange(1, home.taskIds()[0]));
    await vi.waitFor(() => expect(reader.getCurrent().saved).toMatchObject({
        jobTaskId: writer.getCurrent().saved?.jobTaskId, tasks: writer.getCurrent().saved?.tasks,
    }));
    expect(home.lookups - before).toBe(1);

    await act(async () => home.pushTaskChange(2));
    expect(home.lookups - before).toBe(1);
});

it('folds changes during a lookup into one follow-up read', async () => {
    const home = await mountHome({ versioned: true });
    const release = createDeferred<void>();
    onTestFinished(() => release.resolve());
    home.onNextLookup(async response => {
        await release.promise;
        return response;
    });
    const reader = await home.mount();
    await vi.waitFor(() => expect(home.lookups).toBe(1));
    await act(async () => {
        home.pushTaskChange(1);
        home.pushTaskChange(2);
    });
    expect(home.lookups).toBe(1);

    await act(async () => release.resolve());
    await vi.waitFor(() => expect(home.lookups).toBe(2));
    await act(async () => home.pushTaskChange(2));
    expect(home.lookups).toBe(2);
    expect(reader.getCurrent().state.kind).toBe('unsaved');
    await reader.unmount();
    await act(async () => home.pushTaskChange(3));
    expect(home.lookups).toBe(2);
});

it('does not re-read answered plans or session work on pushed Task changes', async () => {
    const home = await mountHome({ versioned: true });
    const answered = await home.mount({ ...home.offer, answered: true });
    const work = await home.mount({ ...home.offer, source: { kind: 'session_work', id: 'work' }, visible: false });
    await vi.waitFor(() => expect(home.lookups).toBe(1));

    await act(async () => home.pushTaskChange(1));
    expect(home.lookups).toBe(1);
    expect(answered.getCurrent().state.kind).toBe('unsaved');
    expect(work.getCurrent().state.kind).toBe('unsaved');
});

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
    expect(home.chatLookups).toHaveLength(0);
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

it.each(['save', 'check'] as const)('records the Work save once in the lead chat through %s', async operation => {
    const home = await mountHome();
    const card = await home.mount({ ...home.offer, source: { kind: 'session_work', id: 'run' }, visible: false });
    if (operation === 'check') {
        home.onNextWrite(() => { throw new TypeError('connection lost after commit'); });
        await act(async () => { expect(await card.getCurrent().save()).toBeNull(); });
        expect(card.getCurrent().state.kind).toBe('unsure');
        expect(home.chatWrites).toHaveLength(0);
    }

    await act(async () => { await card.getCurrent()[operation](); });
    const saved = card.getCurrent().saved;
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(saved).not.toBeNull();
    const taskIds = home.taskIds().filter(taskId => taskId !== saved?.jobTaskId);
    expect(taskIds).toHaveLength(2);
    const digest = createHash('sha256').update(JSON.stringify(['happier.session-work-tasks-saved.v1', 'lead', taskIds])).digest('hex');
    const localId = `${SESSION_WORK_EVENT_LOCAL_ID_PREFIX}saved_as_tasks:${digest}`;
    await vi.waitFor(() => expect([...home.chatRows.keys()]).toEqual([localId]));
    expect(home.chatRows.get(localId)).toMatchObject({
        localId, messageRole: 'event',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId } } },
    });
    const row = home.chatRows.get(localId) as { content: { v: { content: { data: unknown } } } };
    expect(row.content.v.content.data).toEqual({
        type: 'message', message: 'Somebody saved it as tasks. What was under way went on',
        sessionWorkEventV1: { v: 1, kind: 'saved_as_tasks', accountId: 'owner', helpers: [] },
    });
    await act(async () => {
        expect(await card.getCurrent().save()).toEqual(saved);
        expect(await card.getCurrent().check()).toBeNull();
    });
    expect(home.writes).toBe(1);
    expect(home.chatWrites).toHaveLength(1);
});

it('adds no second chat line when another device saves the same Work', async () => {
    const home = await mountHome();
    const offer = { ...home.offer, source: { kind: 'session_work' as const, id: 'run' }, visible: false };
    const first = await home.mount(offer);
    await act(async () => { expect(await first.getCurrent().save()).not.toBeNull(); });
    await vi.waitFor(() => expect(home.chatWrites).toHaveLength(1));
    const second = await home.mount(offer);
    await act(async () => {
        expect((await second.getCurrent().save())?.alreadySaved).toEqual(['build', 'review']);
    });
    expect(home.chatWrites).toHaveLength(1);
    expect(home.chatRows.size).toBe(1);
    expect(home.chatLookups).toHaveLength(1);

    const later = await home.mount({ ...offer, tasks: [...offer.tasks, { id: 'release', title: 'Release' }] });
    await act(async () => {
        expect((await later.getCurrent().save())?.alreadySaved).toEqual(['build', 'review']);
    });
    await vi.waitFor(() => expect(home.chatRows.size).toBe(2));
    expect(home.chatWrites).toHaveLength(2);
});

it('keeps saved Work saved when the chat rejects its event', async () => {
    const home = await mountHome({ rejectChatWrite: true });
    const card = await home.mount({ ...home.offer, source: { kind: 'session_work', id: 'run' }, visible: false });
    await act(async () => { expect(await card.getCurrent().save()).not.toBeNull(); });
    await vi.waitFor(() => expect(home.chatWrites).toHaveLength(1));
    expect(home.chatRows.size).toBe(0);
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(card.getCurrent().saved?.tasks).toHaveLength(2);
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
    const before = home.lookups;
    await act(async () => home.pushTaskChange(1));
    expect(home.lookups).toBe(before);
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

it('compares by request and recovers a revised job after keeping a discussed Task and losing the reply', async () => {
    const home = await mountHome({ versioned: true });
    const offer = { ...home.offer, tasks: [...home.offer.tasks, { id: 'hidden', title: 'Private follow-up' }] };
    const card = await home.mount(offer);
    await act(async () => { await card.getCurrent().save(); });
    const original = card.getCurrent().saved!;
    const review = original.tasks.find(({ planTaskId }) => planTaskId === 'review')!;
    const hidden = original.tasks.find(({ planTaskId }) => planTaskId === 'hidden')!;
    home.hideTaskContent(hidden.taskId);
    await card.rerender({
        ...offer,
        milestones: [{ id: 'test', title: 'Testing' }, { title: 'Release' }],
        tasks: [{ id: 'build', title: 'Build', milestoneId: 'test' }, { id: 'verify', title: 'Verify', milestoneId: 'test' }],
    });
    await vi.waitFor(() => expect(card.getCurrent().state).toEqual({ kind: 'changed' }));
    expect(home.titleReads).toBe(0);
    const before = home.lookups;
    await act(async () => { await card.getCurrent().compare(); });
    expect(home.lookups).toBe(before + 1);
    expect(home.titleReads).toBe(1);
    const change = {
        added: [{ id: 'verify', title: 'Verify', phase: 'Testing' }],
        addedPhases: ['Testing', 'Release'], gone: [{ id: review.taskId, title: 'Review' }],
        goesOn: [], rearranged: 1,
    };
    expect(card.getCurrent().state).toEqual({ kind: 'changed', change });

    home.discuss(review.taskId);
    await act(async () => { expect(await card.getCurrent().useNewVersion()).toBeNull(); });
    expect(card.getCurrent().state).toEqual({ kind: 'changed', change: {
        ...change, gone: [], keeps: change.gone,
    } });
    expect(home.batches.map(batch => batch.removals.map(({ taskId }) => taskId))).toEqual([[review.taskId]]);
    expect(home.writes).toBe(1);

    home.onNextWrite(() => { throw new TypeError('revision reply lost after commit'); });
    await act(async () => { expect(await card.getCurrent().useNewVersion()).toBeNull(); });
    expect(card.getCurrent().state).toEqual({ kind: 'unsure' });
    await act(async () => {
        expect(await card.getCurrent().check()).toMatchObject({
            jobTaskId: original.jobTaskId, tasks: [{ planTaskId: 'build', taskId: original.tasks[0]!.taskId },
                { planTaskId: 'verify' }],
        });
    });
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(home.batches.map(batch => batch.removals.map(({ taskId }) => taskId))).toEqual([[review.taskId], []]);
    expect(home.taskIds()).toEqual(expect.arrayContaining([review.taskId, hidden.taskId]));
    expect(home.writes).toBe(2);
});

it('counts rearranged Tasks once even when their titles are missing from the job list', async () => {
    const home = await mountHome({ versioned: true });
    const card = await home.mount();
    await act(async () => { await card.getCurrent().save(); });
    const build = card.getCurrent().saved!.tasks[0]!.taskId;
    home.hideTaskContent(build);
    await card.rerender({
        ...home.offer,
        milestones: [{ id: 'test', title: 'Testing' }],
        tasks: [{ id: 'build', title: 'Build', milestoneId: 'test' },
            { id: 'review', title: 'Review', milestoneId: 'test' }],
    });
    await vi.waitFor(() => expect(card.getCurrent().state).toEqual({ kind: 'changed' }));
    await act(async () => { await card.getCurrent().compare(); });
    expect(card.getCurrent().state).toMatchObject({ kind: 'changed', change: { rearranged: 2 } });
});

it('replaces a stale review and discards it when the person leaves the comparison', async () => {
    const home = await mountHome({ versioned: true });
    const card = await home.mount();
    await act(async () => { await card.getCurrent().save(); });
    const reviewedTask = card.getCurrent().saved!.tasks[1]!.taskId;
    // A phase-only change also identifies a new offer.
    await card.rerender({ ...home.offer, milestones: [{ title: 'Release' }] });
    await vi.waitFor(() => expect(card.getCurrent().state).toEqual({ kind: 'changed' }));
    await act(async () => { await card.getCurrent().compare(); });
    const staleConfirm = card.getCurrent().useNewVersion;
    home.editTitle(reviewedTask, 'Personally edited review');
    await act(async () => { expect(await staleConfirm()).toBeNull(); });
    expect(card.getCurrent().state).toEqual({ kind: 'changed', change: {
        added: [], addedPhases: ['Release'], gone: [], goesOn: [], rearranged: 0, readAgain: true,
    } });
    expect(home.batches).toHaveLength(0);
    expect(home.writes).toBe(1);
    await act(async () => { expect(await staleConfirm()).toBeNull(); });
    await act(async () => { card.getCurrent().leaveChange(); });
    expect(card.getCurrent().state).toEqual({ kind: 'changed' });
    await act(async () => { expect(await card.getCurrent().useNewVersion()).toBeNull(); });
    expect(home.batches).toHaveLength(0);

    await act(async () => { await card.getCurrent().compare(); });
    await act(async () => { expect(await card.getCurrent().useNewVersion()).not.toBeNull(); });
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(home.batches).toHaveLength(1);
    expect(home.batches[0]!.writes.some(({ content }) => content.t === 'plain'
        && content.v && typeof content.v === 'object' && 'title' in content.v && content.v.title === 'Release')).toBe(true);
    expect(home.writes).toBe(2);
});

it('can save a copy when the Home cannot provide a comparison for its older saved job', async () => {
    const home = await mountHome();
    const card = await home.mount();
    await act(async () => { await card.getCurrent().save(); });
    home.clearVersionBaseline();
    await card.rerender({ ...home.offer, tasks: [{ id: 'build', title: 'Rebuild' }, home.offer.tasks[1]!] });
    await vi.waitFor(() => expect(card.getCurrent().state).toEqual({ kind: 'changed' }));
    await act(async () => { await card.getCurrent().compare(); });
    expect(card.getCurrent().state).toEqual({ kind: 'changed', look: 'failed' });
    await act(async () => { expect(await card.getCurrent().saveAsNew()).not.toBeNull(); });
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(home.writes).toBe(2);
});
