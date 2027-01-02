import { createHash } from 'node:crypto';
import * as React from 'react';
import { TaskResourceMutateRequestV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { SESSION_WORK_EVENT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { act, createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { KvItem } from '@/sync/api/account/apiKv';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';

import { sendPlanAdoption } from './sendPlanAdoption';
import { mountPlanSaveHome } from './planSaveHomeTestHelpers';
import { planTasksHoldStart } from './planTaskSaveState';
import { usePlanTaskSave } from './usePlanTaskSave';

installDisconnectedServerSocketBoundary();
afterEach(standardCleanup);

const giveReview = new Map([['review', { kind: 'person' as const, id: 'peer', name: 'Taylor' }]]);

it('saves edited terms and gives the selected step with one graph write and one Ask, even on two presses', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const card = await home.mount({ ...home.offer, visible: false,
        tasks: [home.offer.tasks[0]!, { ...home.offer.tasks[1]!, title: 'Review the revised draft', details: 'Check the chart', howTested: 'Compare the totals' }] });
    await act(async () => {
        const first = card.getCurrent().save(undefined, undefined, giveReview);
        const second = card.getCurrent().save(undefined, undefined, giveReview);
        expect(second).toBe(first);
        await first;
    });
    const review = card.getCurrent().saved!.tasks[1]!.taskId;
    expect(home.writes).toBe(1);
    expect(home.asks).toEqual([review]);
    expect(home.grants.get(review)).toEqual(new Set(['peer']));
    expect(home.task(review)).toMatchObject({
        title: 'Review the revised draft', notes: 'Check the chart', howTested: 'Compare the totals', owner: 'peer', ask: { to: 'peer' },
    });
});

it('recovers saved Tasks without giving a step until an explicit press', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const card = await home.mount({ ...home.offer, visible: false });
    home.onNextWrite(() => { throw new TypeError('connection lost after commit'); });

    await act(async () => { expect(await card.getCurrent().save(undefined, undefined, giveReview)).toBeNull(); });
    expect(card.getCurrent().state.kind).toBe('unsure');
    await act(async () => { expect(await card.getCurrent().check()).not.toBeNull(); });

    const review = card.getCurrent().saved!.tasks[1]!.taskId;
    expect(home.writes).toBe(1);
    expect(home.grants.size).toBe(0);
    expect(home.asks).toEqual([]);

    await act(async () => { await card.getCurrent().retryStepAssignment('review'); });
    expect(home.grants.get(review)).toEqual(new Set(['peer']));
    expect(home.asks).toEqual([review]);
});

it('keeps a refused gift with its maker and retries just that row', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    home.refuseGrant(true);
    const card = await home.mount({ ...home.offer, visible: false });
    await act(async () => { await card.getCurrent().save(undefined, undefined, giveReview); });
    const review = card.getCurrent().saved!.tasks[1]!.taskId;
    expect(home.task(review).owner ?? 'owner').toBe('owner');
    expect(card.getCurrent().stepAssignments?.get('review')).toMatchObject({ kind: 'refused', reason: 'task_share_required' });
    home.refuseGrant(false);
    await act(async () => { await card.getCurrent().retryStepAssignment?.('review'); });
    expect(home.asks).toEqual([review]);
    expect(home.writes).toBe(1);
});

it('recovers the committed gift after a lost Ask response without another gift', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    home.loseNextAskReply();
    const card = await home.mount({ ...home.offer, visible: false });
    await act(async () => { await card.getCurrent().save(undefined, undefined, giveReview); });
    await act(async () => { await card.getCurrent().retryStepAssignment?.('review'); });
    expect(card.getCurrent().stepAssignments?.get('review')).toMatchObject({ kind: 'given' });
    expect(home.asks).toHaveLength(1);
    expect(home.writes).toBe(1);
});

it('prepares only the agent step when Start includes a step given to a person', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const card = await home.mount({ ...home.offer, visible: false });
    const submit = vi.spyOn(sync, 'submitMessage').mockResolvedValue({
        type: 'success', persistence: 'pending', wake: { attempted: false, state: 'not_needed' },
    });
    onTestFinished(() => { submit.mockRestore(); });
    await act(async () => {
        const start = await card.getCurrent().prepareStart(undefined, undefined, giveReview, 'native');
        expect(start?.forAgent?.tasks.map(({ planTaskId }) => planTaskId)).toEqual(['build']);
        await sendPlanAdoption({
            sessionId: 'lead', plan: {
                summary: 'Please also review the confidential draft',
                sections: [],
                tasks: [...home.offer.tasks],
            }, included: start?.included, saved: start?.forAgent ?? null, displayText: 'Start plan',
        });
    });
    const [build, review] = card.getCurrent().saved!.tasks;
    expect(home.task(build!.taskId)).toMatchObject({ state: 'started' });
    expect(home.task(review!.taskId)).toMatchObject({ state: 'unstarted', owner: 'peer' });
    const text = submit.mock.calls[0]![1];
    expect(text).not.toContain('confidential draft');
    expect(JSON.parse(text.slice('@happier/plan.adopt\n'.length))).toMatchObject({
        tasks: [{ id: 'build' }],
        taskIds: [{ planTaskId: 'build', taskId: build!.taskId }],
        taskInstructions: expect.stringContaining('Do only the steps listed here.'),
    });
});

it.each(['started', 'conflict'] as const)('sends the announced tracker parts only after release (%s)', async claimResult => {
    const claiming = createDeferred<void>();
    const finishClaim = createDeferred<void>();
    let blocked = false;
    const home = await mountPlanSaveHome({ versioned: true, async route(request) {
        if (request.method !== 'PUT' || !/^\/v1\/tasks\/owner\/[^/]+$/.test(request.path)) return;
        const { content } = TaskResourceMutateRequestV1Schema.parse(request.body);
        if (blocked || content.t !== 'plain' || typeof content.v !== 'object' || content.v === null || !('state' in content.v) || content.v.state !== 'started') return;
        blocked = true;
        claiming.resolve();
        await finishClaim.promise;
        if (claimResult === 'conflict') return Response.json({ error: 'task_version_conflict' }, { status: 409 });
    } });
    storage.getState().applySessions([createSessionFixture({ id: home.offer.sessionId, serverId: home.offer.serverId ?? undefined })]);
    const trackerDestination = {
        source: { pluginId: 'happier.linear', localId: 'issues' },
        sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue',
    };
    const card = await home.mount({ ...home.offer, visible: false, trackerDestination,
        tasks: [...home.offer.tasks, { id: 'test', title: 'Test' }] });
    expect(card.getCurrent().trackerDestination).toEqual(trackerDestination);
    let work!: ReturnType<ReturnType<typeof usePlanTaskSave>['prepareStart']>;
    await act(async () => {
        work = card.getCurrent().prepareStart(undefined, undefined, giveReview, 'offer', card.getCurrent().trackerDestination);
        void work.catch(() => {});
        await claiming.promise;
    });
    try {
        expect(card.getCurrent().trackerPress.press).toBeNull();
    } finally {
        await act(async () => {
            finishClaim.resolve();
            if (claimResult === 'conflict') await expect(work).rejects.toThrow();
            else expect((await work)?.forAgent?.tasks.map(task => task.planTaskId)).toEqual(['build', 'test']);
        });
    }
    const saved = card.getCurrent().saved!;
    const [build, review, test] = saved.tasks.map(task => task.taskId);
    if (claimResult === 'started') {
        expect(home.task(build!)).toMatchObject({ state: 'started' });
        expect(home.task(test!)).toMatchObject({ state: 'started' });
    }
    expect(home.task(review!)).toMatchObject({ state: 'unstarted', owner: 'peer' });
    expect(card.getCurrent().trackerPress.press).toBeNull();
    if (claimResult === 'started') {
        await act(async () => { await (await work)?.afterRelease?.(); });
        await vi.waitFor(() => expect(card.getCurrent().trackerPress.press).toMatchObject({
            jobTaskId: saved.jobTaskId, destination: trackerDestination,
            state: { targets: [saved.jobTaskId, build, review, test] },
        }));
    }
});

it.each(['save and start', 'save then reopen'] as const)('leaves a step explicitly assigned to You unstarted on %s', async mode => {
    const home = await mountPlanSaveHome({ versioned: true });
    const offer = { ...home.offer, visible: false };
    const card = await home.mount(offer);
    const picks = new Map([['review', { kind: 'person' as const, id: 'owner', name: 'You' }]]);
    if (mode === 'save and start') {
        await act(async () => {
            const start = await card.getCurrent().prepareStart(undefined, undefined, picks);
            expect(start?.forAgent?.tasks.map(({ planTaskId }) => planTaskId)).toEqual(['build']);
        });
    } else {
        await act(async () => { await card.getCurrent().save(undefined, undefined, picks); });
    }
    const [build, review] = card.getCurrent().saved!.tasks;
    expect(home.writes).toBe(1);
    expect(home.task(review!.taskId)).toMatchObject({ state: 'unstarted', owner: 'owner' });
    expect(home.task(review!.taskId)).not.toHaveProperty('ask');
    expect(home.asks).toEqual([]);
    expect(home.grants.size).toBe(0);
    if (mode === 'save then reopen') {
        await card.unmount();
        const reopened = await home.mount({ ...offer, visible: true });
        await vi.waitFor(() => expect(reopened.getCurrent().savedAssignments?.get('review')).toEqual({ kind: 'person', accountId: 'owner' }));
        await act(async () => {
            const start = await reopened.getCurrent().prepareStart();
            expect(start?.forAgent?.tasks.map(({ planTaskId }) => planTaskId)).toEqual(['build']);
        });
    }
    expect(home.task(build!.taskId)).toMatchObject({ state: 'started' });
    expect(home.task(review!.taskId)).toMatchObject({ state: 'unstarted' });
});

it('keeps the Bot choice on the card while the saved step waits for its prerequisite', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const card = await home.mount({ ...home.offer, visible: false });
    await act(async () => {
        const start = await card.getCurrent().prepareStart(undefined, undefined, new Map([
            ['review', { kind: 'bot', id: 'existing-bot-session', name: 'Reviewer' }],
        ]));
        expect(start?.forAgent?.tasks.map(({ planTaskId }) => planTaskId)).toEqual(['build']);
    });
    const review = card.getCurrent().saved!.tasks[1]!.taskId;
    expect(card.getCurrent().stepAssignments?.get('review')).toMatchObject({
        kind: 'blocked', reason: 'blocker_not_terminal',
    });
    expect(home.task(review)).toMatchObject({ state: 'unstarted' });
    expect(home.asks).toHaveLength(0);
});

it('still excludes a Task given to another person when Start runs from a fresh card', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const writer = await home.mount({ ...home.offer, visible: false });
    await act(async () => { await writer.getCurrent().save(undefined, undefined, giveReview); });
    const reopened = await home.mount({ ...home.offer, visible: true });
    await vi.waitFor(() => expect(reopened.getCurrent().savedAssignments?.get('review')).toEqual({ kind: 'asked', accountId: 'peer' }));
    await act(async () => {
        const start = await reopened.getCurrent().prepareStart();
        expect([...start?.included ?? []]).toEqual(['build']);
    });
    const review = writer.getCurrent().saved!.tasks[1]!.taskId;
    expect(home.task(review)).toMatchObject({ state: 'unstarted', owner: 'peer' });
    expect(home.asks).toEqual([review]);
});

it.each([false, true])('excludes a saved gift on a fresh card in a Session the presser does not own (native: %s)', async native => {
    const home = await mountPlanSaveHome({ versioned: true, readSession: async () => Response.json(
        createPlainSessionByIdResponseFixture(createSessionFixture({ id: 'lead', accessLevel: 'edit' })),
    ) });
    const writer = await home.mount({ ...home.offer, visible: false });
    await act(async () => { await writer.getCurrent().save(undefined, undefined, giveReview); });
    const reopened = await home.mount({ ...home.offer, visible: false });
    await act(async () => {
        const start = reopened.getCurrent().prepareStart(undefined, undefined, undefined, native ? 'native' : 'run');
        expect(await start).toMatchObject({ forAgent: null, included: new Set(['build']) });
    });
    const [build, review] = writer.getCurrent().saved!.tasks;
    expect(home.task(build!.taskId)).toMatchObject({ state: 'unstarted' });
    expect(home.asks).toEqual([review!.taskId]);
});

it.each([false, true])('keeps recorded gifts through Check after a lost lead take (refused: %s)', async refused => {
    const home = await mountPlanSaveHome({ versioned: true });
    home.refuseGrant(refused);
    home.loseNextTakeReply();
    const card = await home.mount({ ...home.offer, visible: false });
    await act(async () => { expect(await card.getCurrent().prepareStart(undefined, undefined, giveReview)).toBeNull(); });
    expect(card.getCurrent().state.kind).toBe('unsure');
    home.restoreTakeRead();
    const review = home.asks[0];
    if (review) home.reclaim(review);
    home.refuseGrant(false);
    await act(async () => { await card.getCurrent().check(); });
    expect(card.getCurrent().state.kind).toBe('saved');
    expect(home.asks).toEqual(refused ? [] : [review]);
    expect(card.getCurrent().stepAssignments?.get('review')).toMatchObject({ kind: refused ? 'refused' : 'given' });
    if (refused) {
        await act(async () => { await card.getCurrent().retryStepAssignment?.('review'); });
        expect(home.asks).toHaveLength(1);
    }
});

it('keeps the graph saved when the Task Home refuses a view-only maker', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    home.setViewOnly();
    const card = await home.mount({ ...home.offer, visible: false });
    await act(async () => { await card.getCurrent().save(undefined, undefined, giveReview); });
    const review = card.getCurrent().saved!.tasks[1]!.taskId;
    expect(card.getCurrent().stepAssignments?.get('review')).toMatchObject({ kind: 'refused', reason: 'task_access_forbidden' });
    expect(home.grants.size).toBe(0);
    expect(home.asks).toHaveLength(0);
    expect(home.task(review).owner ?? 'owner').toBe('owner');
});

it('shows Tasks saved on another open device with one lookup and one work read for its change', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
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
    // The saved-plan lookup and the selected work read, which also loads the parent job.
    expect(home.lookups - before).toBe(3);

    await act(async () => home.pushTaskChange(2));
    expect(home.lookups - before).toBe(3);
});

it('folds changes during a lookup into one follow-up read', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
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
    const home = await mountPlanSaveHome({ versioned: true });
    const answered = await home.mount({ ...home.offer, answered: true });
    const work = await home.mount({ ...home.offer, source: { kind: 'session_work', id: 'work' }, visible: false });
    await vi.waitFor(() => expect(home.lookups).toBe(1));

    await act(async () => home.pushTaskChange(1));
    expect(home.lookups).toBe(1);
    expect(answered.getCurrent().state.kind).toBe('unsaved');
    expect(work.getCurrent().state.kind).toBe('unsaved');
});

it('returns the committed job and Task ids to Start', async () => {
    const home = await mountPlanSaveHome();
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
    expect(card.getCurrent().trackerPress.press).toBeNull();
});

it('lets the person cancel or choose an existing Task before saving the plan', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const about = { source: { pluginId: 'happier.github', localId: 'issues' },
        kindId: 'issue', collisionScope: 'github.com/example/repo', entryId: '17' };
    const taskIds: string[] = [];
    for (const [index, title] of ['First loose', 'Second loose'].entries()) {
        const card = await home.mount({
            ...home.offer, source: { kind: 'plan_run', id: `existing-${index}` },
            tasks: [{ id: 'existing', title, about }], visible: false,
        });
        await act(async () => { taskIds.push((await card.getCurrent().save())!.tasks[0]!.taskId); });
    }
    const card = await home.mount({ ...home.offer, visible: false, tasks: [
        { id: 'fix', title: 'Fix the issue', about }, { id: 'check', title: 'Check the fix' },
    ] });
    await act(async () => { await card.getCurrent().save(); });
    expect(card.getCurrent().taskChoice).toMatchObject({ planTaskId: 'fix', title: 'Fix the issue' });
    // Start waits for the answer, and each row tells what the others don't.
    expect(card.getCurrent().state).toEqual({ kind: 'choosing', title: 'Fix the issue' });
    expect(planTasksHoldStart(card.getCurrent().state)).toBe(true);
    expect(card.getCurrent().taskChoice!.choices.map(({ facts }) => facts?.state)).toEqual(['unstarted', 'unstarted']);
    expect(card.getCurrent().taskChoice?.choices.map(({ task }) => task.taskId).sort()).toEqual([...taskIds].sort());
    await act(async () => { card.getCurrent().cancelTaskChoice(); });
    expect(card.getCurrent().state.kind).toBe('unsaved');
    expect(card.getCurrent().taskChoice).toBeUndefined();
    expect(home.taskIds()).toEqual([...taskIds].sort());
    await act(async () => { await card.getCurrent().save(); });
    const choice = card.getCurrent().taskChoice!.choices.find(({ task }) => task.taskId === taskIds[1])!;
    await act(async () => { await card.getCurrent().chooseTask(choice.task); });
    expect(card.getCurrent().saved?.tasks[0]).toMatchObject({ planTaskId: 'fix', taskId: taskIds[1] });
    expect(card.getCurrent().taskChoice).toBeUndefined();
});

it('stores the phase and piece ranks from Save as tasks', async () => {
    const home = await mountPlanSaveHome();
    const card = await home.mount({
        ...home.offer,
        milestones: [{ id: 'build', title: 'Build' }, { id: 'ship', title: 'Ship' }],
        tasks: [
            { id: 'compile', title: 'Compile', milestoneId: 'build' },
            { id: 'test', title: 'Test', milestoneId: 'build' },
            { id: 'publish', title: 'Publish', milestoneId: 'ship' },
        ],
    });
    await act(async () => { await card.getCurrent().save(); });

    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 3 });
    expect(home.unfinishedTitlesInOrder()).toEqual(['Move the project', 'Build', 'Ship', 'Compile', 'Test', 'Publish']);
});

it.each([
    { viewer: 'colleague', accessLevel: 'edit' },
    { viewer: 'guest', accessLevel: 'view' },
] as const)('saves a shared plan to the $viewer list without copying it to the owner’s tracker', async ({ viewer, accessLevel }) => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const ownerRows = new Map<string, KvItem>();
    const viewerRows = new Map<string, KvItem>();
    const kv = {
        owner: createAccountKvHttpFixture({ rows: ownerRows }),
        [viewer]: createAccountKvHttpFixture({ rows: viewerRows }),
    };
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://shared-plan-save.test', accountId: viewer, currentAccount: true }],
        async route({ accountId, url, method, path, body }) {
            if (path === '/v1/tasks') return Response.json({ tasks: [] });
            if (accountId !== 'owner' && accountId !== viewer) return undefined;
            return await kv[accountId].handleFetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }) ?? undefined;
        },
    });
    onTestFinished(served.dispose);
    const serverId = served.homes.home!.id;
    const sessionId = 'owners-lead';
    storage.getState().applySessions([createSessionFixture({
        id: sessionId, serverId, ownerAccountId: 'owner', accessLevel,
    })]);
    const card = await renderHook(usePlanTaskSave, { initialProps: {
        sessionId, serverId, source: { kind: 'plan_run', id: 'proposed-run' },
        tasks: [{ id: 'check', title: 'Check the fixtures' }], visible: true,
        trackerDestination: {
            source: { pluginId: 'happier.linear', localId: 'issues' },
            sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue',
        },
    } });
    expect(ownerRows.size).toBe(0);
    expect(viewerRows.size).toBe(0);
    await act(async () => {
        const saved = await card.getCurrent().save();
        expect(saved?.tasks.map(task => task.planTaskId)).toEqual(['check']);
        expect(viewerRows.has(`todo.${saved!.tasks[0]!.taskId}`)).toBe(true);
    });
    expect(ownerRows.size).toBe(0);
    expect(card.getCurrent().trackerPress.press).toBeNull();
    expect(card.getCurrent().trackerDestination).toBeUndefined();
    expect(card.getCurrent().saved?.jobTaskId).toBeUndefined();
});

it.each(['lost', 'unreadable'] as const)('checks a %s commit reply without creating a second job', async reply => {
    const home = await mountPlanSaveHome();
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

it.each(['save', 'check'] as const)('writes the Work save event on an explicit Save only (%s)', async operation => {
    const home = await mountPlanSaveHome();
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
    if (operation === 'check') {
        expect(home.chatWrites).toHaveLength(0);
        expect(home.writes).toBe(1);
        return;
    }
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
    const home = await mountPlanSaveHome();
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
    const home = await mountPlanSaveHome({ rejectChatWrite: true });
    const card = await home.mount({ ...home.offer, source: { kind: 'session_work', id: 'run' }, visible: false });
    await act(async () => { expect(await card.getCurrent().save()).not.toBeNull(); });
    await vi.waitFor(() => expect(home.chatWrites).toHaveLength(1));
    expect(home.chatRows.size).toBe(0);
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(card.getCurrent().saved?.tasks).toHaveLength(2);
});

it('keeps Check save unsure when the committed Task content is unavailable', async () => {
    const home = await mountPlanSaveHome();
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
    const home = await mountPlanSaveHome();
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
    expect(home.lookups).toBe(before + 2);
    expect(home.writes).toBe(1);
});

it('preserves the original job when a changed offer is saved as a copy and checked after a lost reply', async () => {
    const home = await mountPlanSaveHome();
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
    const home = await mountPlanSaveHome();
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
    const home = await mountPlanSaveHome();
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
    const home = await mountPlanSaveHome();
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
    const home = await mountPlanSaveHome();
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

it('reopens a single Task saved locally with a tracker destination in the offer', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    storage.getState().applySessions([createSessionFixture({ id: home.offer.sessionId, serverId: home.offer.serverId ?? undefined })]);
    const trackerDestination = {
        source: { pluginId: 'happier.linear', localId: 'issues' },
        sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue',
    };
    const offer = { ...home.offer, tasks: home.offer.tasks.slice(0, 1), trackerDestination };
    const card = await home.mount(offer);
    expect(card.getCurrent().trackerDestination).toEqual(trackerDestination);
    await act(async () => { await card.getCurrent().save(); });
    const saved = card.getCurrent().saved;
    expect(saved?.tasks).toHaveLength(1);
    expect(card.getCurrent().trackerPress.press).toBeNull();
    expect(saved?.jobTaskId).toBeUndefined();
    await card.unmount();

    const beforeLookup = await home.mount({ ...offer, visible: false });
    await act(async () => {
        await beforeLookup.getCurrent().save(undefined, undefined, undefined, beforeLookup.getCurrent().trackerDestination);
    });
    expect(beforeLookup.getCurrent().saved?.tasks).toEqual(saved?.tasks);
    expect(beforeLookup.getCurrent().trackerPress.press).toBeNull();
    expect(home.writes).toBe(1);
    await beforeLookup.unmount();

    const reopened = await home.mount(offer);
    await vi.waitFor(() => expect(reopened.getCurrent().state.kind).toBe('saved'));
    expect(reopened.getCurrent().saved?.tasks).toEqual(saved?.tasks);
    expect(reopened.getCurrent().trackerPress.press).toBeNull();
});

it.each(['save', 'check'] as const)('sends a tracker copy only for a confirmed Save when %s recovers the saved job', async operation => {
    const home = await mountPlanSaveHome({ versioned: true });
    storage.getState().applySessions([createSessionFixture({ id: home.offer.sessionId, serverId: home.offer.serverId ?? undefined })]);
    const offer = {
        ...home.offer, tasks: home.offer.tasks.slice(0, 1),
        trackerDestination: {
            source: { pluginId: 'happier.linear', localId: 'issues' },
            sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue',
        },
    };
    const card = await home.mount(offer);
    if (operation === 'check') {
        home.onNextWrite(() => { throw new TypeError('connection lost after commit'); });
        await act(async () => { expect(await card.getCurrent().save(undefined, undefined, undefined, card.getCurrent().trackerDestination)).toBeNull(); });
        expect(card.getCurrent().trackerPress.press).toBeNull();
    }
    await act(async () => {
        if (operation === 'check') await card.getCurrent().check();
        else await card.getCurrent().save(undefined, undefined, undefined, card.getCurrent().trackerDestination);
    });
    const saved = card.getCurrent().saved;
    expect(saved).toMatchObject({
        jobTaskId: expect.any(String), tasks: [{ planTaskId: 'build', taskId: expect.any(String) }],
    });
    expect(card.getCurrent().state.kind).toBe('saved');
    if (operation === 'save') {
        await vi.waitFor(() => expect(card.getCurrent().trackerPress.press).toMatchObject({
            jobTaskId: saved?.jobTaskId, destination: offer.trackerDestination, state: { kind: 'unknown' },
        }));
    } else {
        expect(card.getCurrent().trackerPress.press).toBeNull();
    }
    const firstPress = card.getCurrent().trackerPress.press;
    await act(async () => { expect(await card.getCurrent().save()).toEqual(saved); });
    expect(card.getCurrent().trackerPress.press).toBe(firstPress);
    expect(home.writes).toBe(1);
    await card.rerender({ ...offer, trackerDestination: undefined });
    expect(card.getCurrent().trackerDestination).toBeUndefined();
    expect(card.getCurrent().trackerPress.press).toBe(firstPress);
    await card.unmount();

    const reopened = await home.mount(offer);
    await vi.waitFor(() => expect(reopened.getCurrent().saved).toEqual(saved));
    expect(reopened.getCurrent().trackerPress.press).toBeNull();
});

it('shows the saved mapping when a suspended transcript returns after the commit reply', async () => {
    const home = await mountPlanSaveHome();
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
    const home = await mountPlanSaveHome({ versioned: true });
    storage.getState().applySessions([createSessionFixture({ id: home.offer.sessionId, serverId: home.offer.serverId ?? undefined })]);
    const offer = { ...home.offer, tasks: [...home.offer.tasks, { id: 'hidden', title: 'Private follow-up' }] };
    const card = await home.mount(offer);
    await act(async () => { await card.getCurrent().save(); });
    const original = card.getCurrent().saved!;
    const review = original.tasks.find(({ planTaskId }) => planTaskId === 'review')!;
    const hidden = original.tasks.find(({ planTaskId }) => planTaskId === 'hidden')!;
    home.hideTaskContent(hidden.taskId);
    await card.rerender({
        ...offer,
        trackerDestination: {
            source: { pluginId: 'happier.linear', localId: 'issues' },
            sourceInstanceId: '199bcf49-ad27-419a-9954-7a2c661b313d', kindId: 'issue',
        },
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
        goesOn: [], rearranged: 1, job: 'Move the project',
        // The job as it stands, with what is added and what falls away laid over it.
        picture: [
            { key: '', title: '', tasks: [{ id: original.tasks[0]!.taskId, title: 'Build', state: 'can_start' }, { id: review.taskId, title: 'Review', state: 'gone' }] },
            { key: 'new-phase:0', title: 'Testing', tasks: [{ id: 'new:verify', title: 'Verify', state: 'new' }] },
            { key: 'new-phase:1', title: 'Release', tasks: [] },
        ],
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
    const destination = card.getCurrent().trackerDestination;
    expect(destination).toBeDefined();
    await act(async () => { expect(await card.getCurrent().useNewVersion(undefined, undefined, destination)).toBeNull(); });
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
    expect(card.getCurrent().trackerPress.press).toBeNull();
    expect(home.writes).toBe(2);
});

it('lays the change over the job in its own phases and saved order, without the person\'s other Tasks', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const offer = { ...home.offer, milestones: [{ id: 'write', title: 'Write' }, { id: 'send', title: 'Send' }],
        tasks: [{ id: 'text', title: 'Write the text', milestoneId: 'write' }, { id: 'photos', title: 'Choose the photos', milestoneId: 'write' }, { id: 'mail', title: 'Send the mail', milestoneId: 'send' }] };
    const other = await home.mount({ ...home.offer, title: 'Another job', source: { kind: 'plan_run', id: 'other' } });
    await act(async () => { await other.getCurrent().save(); });
    await other.unmount();
    const card = await home.mount(offer);
    await act(async () => { await card.getCurrent().save(); });
    await card.rerender({ ...offer, tasks: [...offer.tasks, { id: 'thanks', title: 'Say thank you', milestoneId: 'send' }] });
    await vi.waitFor(() => expect(card.getCurrent().state).toEqual({ kind: 'changed' }));
    await act(async () => { await card.getCurrent().compare(); });
    expect(card.getCurrent().state).toMatchObject({ kind: 'changed', change: { picture: [
        { title: 'Write', tasks: [{ title: 'Write the text' }, { title: 'Choose the photos' }] },
        { title: 'Send', tasks: [{ title: 'Send the mail' }, { title: 'Say thank you', state: 'new' }] },
    ] } });
});

it('counts rearranged Tasks once even when their titles are missing from the job list', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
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

it('replaces a stale review and names what began meanwhile', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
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
    expect(card.getCurrent().state).toMatchObject({ kind: 'changed', change: {
        added: [], addedPhases: ['Release'], gone: [], goesOn: [], rearranged: 0, readAgain: { began: [], goneBefore: 0 },
    } });
    expect(home.batches).toHaveLength(0);
    expect(home.writes).toBe(1);
    await act(async () => { expect(await staleConfirm()).toBeNull(); });
    expect(home.batches).toHaveLength(0);

    await act(async () => { expect(await card.getCurrent().useNewVersion()).not.toBeNull(); });
    expect(card.getCurrent().state).toEqual({ kind: 'saved', count: 2 });
    expect(home.batches).toHaveLength(1);
    expect(home.batches[0]!.writes.some(({ content }) => content.t === 'plain'
        && content.v && typeof content.v === 'object' && 'title' in content.v && content.v.title === 'Release')).toBe(true);
    expect(home.writes).toBe(2);
});

it('keeps work that began while the person was looking, and tells the card when the job was changed on its page', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const card = await home.mount();
    await act(async () => { await card.getCurrent().save(); });
    const [build, review] = card.getCurrent().saved!.tasks;
    const next = { ...home.offer, tasks: [{ id: 'pay', title: 'Pay' }] };
    await card.rerender(next);
    const page = await home.mount(next);
    for (const view of [card, page]) await vi.waitFor(() => expect(view.getCurrent().state).toEqual({ kind: 'changed' }));
    await act(async () => { await page.getCurrent().compare(); });
    home.begin(build!.taskId);
    await act(async () => { expect(await page.getCurrent().useNewVersion()).toBeNull(); });
    expect(page.getCurrent().state).toMatchObject({ kind: 'changed', change: {
        gone: [{ id: review!.taskId }], goesOn: [{ id: build!.taskId, title: 'Build' }], readAgain: { began: ['Build'], goneBefore: 2 },
    } });
    expect(home.writes).toBe(1);

    await card.rerender({ ...next, visible: false });
    await act(async () => { expect(await page.getCurrent().useNewVersion()).not.toBeNull(); });
    expect(home.taskIds()).not.toContain(review!.taskId);
    expect(home.taskIds()).toContain(build!.taskId);
    await card.rerender(next);
    await vi.waitFor(() => expect(card.getCurrent().state.kind).toBe('saved'));
});

it('can save a copy when the Home cannot provide a comparison for its older saved job', async () => {
    const home = await mountPlanSaveHome();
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

it('finishes a first lookup after the card was hidden and shown meanwhile', async () => {
    const home = await mountPlanSaveHome({ versioned: true });
    const release = createDeferred<void>();
    onTestFinished(() => release.resolve());
    home.onNextLookup(async response => {
        await release.promise;
        return response;
    });
    const reader = await home.mount();
    await vi.waitFor(() => expect(home.lookups).toBe(1));
    expect(reader.getCurrent().lookupPending).toBe(true);
    await reader.rerender({ ...home.offer, visible: false });
    await reader.rerender(home.offer);
    await act(async () => release.resolve());
    await vi.waitFor(() => expect(reader.getCurrent().lookupPending).toBe(false));
});
