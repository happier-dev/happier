import { afterEach, expect, it, vi } from 'vitest';
import { TaskAccessGrantsListResponseV1Schema, type TaskAccessGrantRowV1 } from '@happier-dev/protocol/todos/taskResourceV1';

import { act, renderHook } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';
import { usePluginUiPeopleDirectory } from './usePluginUiPeopleDirectory';

// Vitest substitutes Metro's lazy loader. The mounted Actions run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

it('says at a person that the Task it was shared with can’t be opened, as it stands at each opening', async () => {
    const me = 'artifact-account';
    const peer = 'grace-account';
    let shared = false;
    let held: Promise<void> | undefined;
    const readiness = { readyCount: 0, pendingCount: 0, unavailableCounts: { plain_account: 1, encryption_setup_required: 0, encryption_inconsistent: 0 } };
    const store = fixture = await createPlainArtifactHomeFixture('https://people-directory.test', { serverFeatures: createRootLayoutFeaturesResponse(), handleRequest: async path => {
        const { pathname } = new URL(path, 'https://people-directory.test');
        if (pathname === '/v1/user/search') return peopleAnswer(peer);
        if (pathname === `/v1/tasks/${me}/task-7/grants`) await held;
        if (pathname === `/v1/tasks/${me}/task-7/grants`) return Response.json(TaskAccessGrantsListResponseV1Schema.parse({
            ownerAccountId: me, taskId: 'task-7', access: 'owner', grants: shared ? [
                { principal: { kind: 'account', accountId: peer }, accessLevel: 'edit', createdByAccountId: me, createdAt: 1, display: { name: null }, readiness }] : [] }));
        return null;
    } });
    const scope = { serverId: store.home.id, accountId: me };
    const hook = await renderHook(({ opened }: { opened: number }) => usePluginUiPeopleDirectory({ scope, enabled: true,
        task: { taskId: 'task-7', ownerAccountId: me, opened } }), { initialProps: { opened: 0 } });
    const reads = () => store.requests.filter(request => request.path.endsWith('/grants')).length;
    const note = () => hook.getCurrent().people.find(person => person.accountId === peer)?.note;
    expect(reads()).toBe(0);
    await hook.rerender({ opened: 1 });
    await waitForHomeGovernance(() => expect(note()).toBe(t('sessionWork.cameBack.person.getsTask')));
    expect(reads()).toBe(1);
    shared = true;
    let release = () => {};
    held = new Promise(resolve => { release = resolve; });
    await act(async () => { await hook.rerender({ opened: 2 }); });
    await waitForHomeGovernance(() => expect(reads()).toBe(2));
    // Whoever could be picked now would not know what the person gets.
    expect(hook.getCurrent()).toMatchObject({ status: 'loading', people: [] });
    release();
    await waitForHomeGovernance(() => expect(note()).toBe(t('shareSheet.tasks.readiness.homeManaged')));
    expect(reads()).toBe(2);
    expect(hook.getCurrent().people.find(person => person.accountId === peer)?.gainsAccess).toBeUndefined();
    await hook.unmount();
});

function peopleAnswer(accountId: string) {
    return Response.json({ users: [{ id: accountId, firstName: 'Grace', lastName: null, username: 'grace',
        avatar: null, bio: null, status: 'friend', publicKey: null }], nextCursor: null });
}

it.each([
    { title: 'owner shares an unshared Task', access: 'owner', expected: 'getsTask' },
    { title: 'the picked person leaves the list again when the search closes', access: 'owner', expected: 'getsTask', searchedAway: true },
    { title: 'owner upgrades a viewer', access: 'owner', viewerGrant: true, expected: 'getsEdit' },
    { title: 'editor cannot share', access: 'edit', expected: 'cantOpenYet' },
    { title: 'failed grants read', access: 'owner', failed: true },
    { title: 'Team grant keeps recipient access unknown', access: 'owner', team: true },
    { title: 'share refused', access: 'owner', expected: 'getsTask', refuse: 'share' },
    { title: 'a concurrent edit replaces the assignee during Share', access: 'owner', expected: 'getsTask', superseded: true },
    { title: 'Ask refused after Share', access: 'owner', expected: 'getsTask', refuse: 'ask' },
] as const)('uses the picker admission and the existing Share then Ask Actions: $title', async scenario => {
    const me = 'artifact-account';
    const owner = scenario.access === 'owner' ? me : 'owner-account';
    const peer = 'grace-account';
    const taskId = 'task-7';
    const path = `/v1/tasks/${owner}/${taskId}`;
    const mutations: { path: string; body: Record<string, unknown> }[] = [];
    let version = 4;
    let grant: 'view' | 'edit' | undefined = 'viewerGrant' in scenario ? 'view' : undefined;
    let content = { t: 'plain', v: { id: taskId, title: 'Task', done: false, owner: peer, createdAt: 1, updatedAt: 1 } };
    const grantFacts = { createdByAccountId: owner, createdAt: 1, display: { name: null } };
    const store = fixture = await createPlainArtifactHomeFixture('https://people-directory.test', {
        serverFeatures: createRootLayoutFeaturesResponse(),
        handleRequest: async (target, init) => {
            const { pathname, searchParams } = new URL(target, 'https://people-directory.test');
            if (pathname === '/v1/user/search') return [...searchParams.values()].includes('nobody')
                ? Response.json({ users: [], nextCursor: null }) : peopleAnswer(peer);
            if (pathname === `${path}/grants` && init?.method !== 'PUT') {
                if ('failed' in scenario) return Response.json({ error: 'task_access_forbidden' }, { status: 403 });
                const grants: TaskAccessGrantRowV1[] = grant
                    ? [{ ...grantFacts, principal: { kind: 'account', accountId: peer }, accessLevel: grant,
                        ...('refuse' in scenario ? { readiness: { readyCount: 0, pendingCount: 0,
                            unavailableCounts: { plain_account: 1, encryption_setup_required: 0, encryption_inconsistent: 0 } } } : {}) }]
                    : 'team' in scenario ? [{ ...grantFacts, principal: { kind: 'team', teamId: 'team' }, accessLevel: 'view' }] : [];
                return Response.json(TaskAccessGrantsListResponseV1Schema.parse({ ownerAccountId: owner, taskId, access: scenario.access, grants }));
            }
            if (init?.method === 'PUT' && typeof init.body === 'string') {
                const body = JSON.parse(init.body);
                mutations.push({ path: pathname, body });
                if (pathname === `${path}/grants`) {
                    if ('refuse' in scenario && scenario.refuse === 'share')
                        return Response.json({ error: 'task_access_forbidden' }, { status: 403 });
                    grant = 'edit';
                    if ('superseded' in scenario) {
                        content = { ...content, v: { ...content.v, owner: 'other-person' } };
                        version++;
                    }
                    return Response.json({ changed: true });
                }
                if (pathname === path) {
                    if ('refuse' in scenario && scenario.refuse === 'ask')
                        return Response.json({ error: 'task_share_required' }, { status: 409 });
                    content = body.content;
                    version++;
                }
            }
            if (pathname === path) return Response.json({ ownerAccountId: owner, taskId, version, content,
                access: scenario.access, encryptionMode: 'plain', encryptedDataKey: null });
            return null;
        },
    });
    const scope = { serverId: store.home.id, accountId: me };
    const hook = await renderHook<ReturnType<typeof usePluginUiPeopleDirectory>, { opened: number; openedTask: string; query?: string }>(
        ({ opened, openedTask, query }) =>
            usePluginUiPeopleDirectory({ scope, enabled: true, ...(query === undefined ? {} : { query }), task: { taskId: openedTask, ownerAccountId: owner, opened } }),
        { initialProps: { opened: 1, openedTask: taskId } },
    );
    const person = () => hook.getCurrent().people.find(candidate => candidate.accountId === peer);
    const gainsAccess = 'expected' in scenario && scenario.expected !== 'cantOpenYet';
    const key = 'expected' in scenario && scenario.expected ? `sessionWork.cameBack.person.${scenario.expected}` as const : undefined;
    await waitForHomeGovernance(() => {
        expect(store.requests.filter(request => request.path === `${path}/grants` && request.method === 'GET')).toHaveLength(1);
        expect(person()).toBeDefined();
        expect(person()?.note).toBe(key === undefined ? undefined : t(key));
        expect(person()?.gainsAccess).toBe(gainsAccess ? true : undefined);
    });
    expect(mutations).toEqual([]);

    await act(async () => { await hook.getCurrent().giveTask?.('not-in-directory'); });
    expect(mutations).toEqual([]);

    if ('searchedAway' in scenario) {
        await hook.rerender({ opened: 1, openedTask: taskId, query: 'nobody' });
        await waitForHomeGovernance(() => expect(person()).toBeUndefined());
    }
    let warning: string | null | undefined;
    await act(async () => { warning = await hook.getCurrent().giveTask?.(peer); });
    expect(warning).toBe('refuse' in scenario
        ? t(scenario.refuse === 'share' ? 'shareSheet.tasks.errors.ownerOnly' : 'shareSheet.tasks.readiness.homeManaged') : null);
    expect(mutations.map(mutation => mutation.path)).toEqual(gainsAccess
        ? 'superseded' in scenario || ('refuse' in scenario && scenario.refuse === 'share') ? [`${path}/grants`] : [`${path}/grants`, path] : []);
    if (gainsAccess) {
        expect(mutations[0]?.body).toMatchObject({ principal: { kind: 'account', accountId: peer }, accessLevel: 'edit' });
        if (mutations.length === 2) expect(mutations[1]?.body).toMatchObject({ expectedVersion: 4, ask: { kind: 'asked', accountId: peer } });
    }
    if ('searchedAway' in scenario) {
        await hook.rerender({ opened: 1, openedTask: taskId });
        await waitForHomeGovernance(() => expect(person()).toBeDefined());
    }
    const shared = gainsAccess && !('refuse' in scenario && scenario.refuse === 'share');
    // Given access the person still can't use: the reason stands at them too, not "try again".
    const askRefused = 'refuse' in scenario && scenario.refuse === 'ask';
    expect(person()?.note).toBe(askRefused ? t('shareSheet.tasks.readiness.homeManaged') : shared || key === undefined ? undefined : t(key));
    expect(person()?.gainsAccess).toBe(gainsAccess && !shared ? true : undefined);
    expect(store.requests.filter(request => request.path === `${path}/grants` && request.method === 'GET')).toHaveLength(askRefused ? 2 : 1);
    if (shared) {
        const writes = mutations.length;
        await act(async () => { await hook.getCurrent().giveTask?.(peer); });
        expect(mutations).toHaveLength(writes);
    }
    await hook.rerender({ opened: 1, openedTask: 'other-task' });
    expect(person()?.note).toBeUndefined();
    await hook.unmount();
});
