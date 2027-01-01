import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { t } from '@/text';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { TaskResourceSelectionV1Schema, TaskResourceV1Schema, TaskResourcesListResponseV1Schema, TaskResourceMutateRequestV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';

const homes = createHomeGovernanceHarness();
// The confirmation dialog is a platform boundary; Action admission and dispatch stay real.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => { vi.restoreAllMocks(); await homes.reset(); });

async function restoreHome(serverId: string, serverUrl: string) {
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Home credentials unavailable');
    await restoreConnectionToActiveServer(credentials);
    homes.answer(serverId, 'GET /v1/tasks', { status: 404, body: { statusCode: 404, error: 'Not Found', message: 'Route GET:/v1/tasks not found' } });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' });
}

async function openDiscussionTaskInventory() {
    const url = 'https://discussion-tasks.test';
    const serverId = await homes.addHome({ name: 'Discussion Tasks', serverUrl: url, accountId: 'owner', currentAccount: true });
    await restoreHome(serverId, url);
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected Discussion Account lifetime');
    const { useDiscussionLinkedTasks } = await import('@/components/discussions/useDiscussionWork');
    const { publishActivePluginCollectionChanges } = await import('@/sync/api/plugins/data/pluginCollectionChangeWatch');
    const { buildTaskResourceChangeEntityIdV1 } = await import('@happier-dev/protocol/actions/internalTaskActions');
    const reads: (string[] | null)[] = [];
    let cursor = 50;
    let fail = false;
    let legacySelection = false;
    let hold: Promise<void> | undefined;
    const task = (id: string, title: string, discussionId: string, ownerAccountId = 'owner') => ({
        ownerAccountId, taskId: id, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: cursor,
        content: { t: 'plain', v: { id, title, done: false, createdAt: 1, updatedAt: cursor, discussion: { serverId, discussionId } } },
    });
    let rows = [task('linked', 'Linked Task', 'open'), task('elsewhere', 'Elsewhere', 'other')];
    homes.answer(serverId, 'GET /v1/tasks', { select: (_input, request) => {
        const query = new URL(request.url).searchParams.get('selection');
        const selection = query ? TaskResourceSelectionV1Schema.parse(JSON.parse(query)) : null;
        reads.push(selection?.tasks.map(address => address.taskId) ?? null);
        const bodyAfter = hold;
        hold = undefined;
        if (fail) return { status: 503, body: {} };
        return {
            bodyAfter,
            body: TaskResourcesListResponseV1Schema.parse({
                tasks: selection && !legacySelection ? rows.filter(row => selection.tasks.some(address =>
                    address.ownerAccountId === row.ownerAccountId && address.taskId === row.taskId)) : rows,
                ...(selection && !legacySelection ? { selectionApplied: true } : {}),
                unavailableTasks: [{ ownerAccountId: 'colleague', taskId: 'withheld', error: 'task_content_unavailable', reason: 'recipient_key_pending' }],
            }),
        };
    } });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    const mount = (accountLifetime = lifetime) => renderHook(() => useDiscussionLinkedTasks({ accountLifetime, enabled: true,
        discussion: { serverId, discussionId: 'open' } }));
    const publish = (taskId: string) => act(async () => {
        publishActivePluginCollectionChanges([{ cursor: ++cursor, kind: 'kv', changedAt: cursor,
            entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: 'owner', taskId }) }], undefined, lifetime.scope);
    });
    return {
        serverId, reads, mount, publish, captureActiveServerAccountScopeLifetime,
        relink() { rows[0] = task('linked', 'Linked Task', 'other'); return publish('linked'); },
        remove() { rows = rows.filter(row => row.taskId !== 'linked'); },
        answerLinked(title: string, id = 'linked', owner = 'owner') {
            rows = [...rows.filter(row => row.taskId !== id), task(id, title, 'open', owner)];
        },
        fail(value: boolean) { fail = value; },
        legacy() { legacySelection = true; },
        holdNext(response: Promise<void>) { hold = response; },
    };
}

describe('internal Task Action captured Account authority', () => {
    it('does not expose a withheld Task or a readable Task attached to another Discussion', async () => {
        const work = await openDiscussionTaskInventory();
        const hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            expect(hook.getCurrent().tasks).toEqual([
                expect.objectContaining({ title: 'Linked Task', mine: true }),
            ]);
        } finally { await hook.unmount(); }
    });

    it('evicts a Task when an admitted Task change moves it out of the open Discussion', async () => {
        const work = await openDiscussionTaskInventory();
        const hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().tasks.map(task => task.title)).toContain('Linked Task'));
            await work.relink();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', tasks: [] }));
            expect(work.reads).toEqual([null, ['linked']]);
        } finally { await hook.unmount(); }
    });

    it('saves a corrected title through the Task edit and sends no grant when the edit is refused', async () => {
        const url = 'https://task-share-title.test';
        const serverId = await homes.addHome({ name: 'Task title', serverUrl: url, accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, url);
        const { Modal } = await import('@/modal');
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const { createTaskShareAdapter } = await import('@/components/sharing/tasks/taskShareAdapter');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
        const address = { taskId: 'shared', ownerAccountId: 'owner' };
        const path = '/v1/tasks/owner/shared';
        let resource = TaskResourceV1Schema.parse({
            ...address, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 3,
            content: { t: 'plain', v: { id: 'shared', title: 'Original title', done: false, createdAt: 1, updatedAt: 1 } },
        });
        let refused = true;
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        homes.answer(serverId, `GET ${path}`, { select: () => ({ body: resource }) });
        homes.answer(serverId, `GET ${path}/grants`, { body: { ...address, access: 'owner', grants: [] } });
        homes.answer(serverId, `PUT ${path}`, { select: input => {
            const edit = TaskResourceMutateRequestV1Schema.parse(input);
            if (refused) return { status: 403, body: { error: 'task_access_forbidden' } };
            resource = TaskResourceV1Schema.parse({ ...resource, version: 4, content: edit.content });
            return { body: resource };
        } });
        const hook = await renderHook(() => useTaskShareController({ ...address, scope }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().disclosure).not.toBeNull());
            const getTitle = () => {
                const adapter = createTaskShareAdapter({ ...hook.getCurrent(), readOnly: false });
                const section = adapter.sections?.({ idPrefix: '', editable: true, onExpand: () => {} }).leading?.[0];
                return section?.kind === 'static' ? section.options.find(option => option.id === 'disclosure:task-title') : undefined;
            };
            const title = getTitle();
            expect(title?.label).toBe('Original title');
            await act(async () => { title?.onSelect?.(); });
            const options = vi.mocked(Modal.prompt).mock.lastCall?.[2];
            expect(options?.defaultValue).toBe('Original title');
            const save = options?.beforeConfirm;
            if (!save) throw new Error('Expected a save that keeps the prompt open on refusal');
            await act(async () => {
                await expect(save('Corrected title')).rejects.toMatchObject({ message: 'task_access_forbidden' });
            });
            expect(getTitle()?.label).toBe('Original title');
            expect(homes.requests.filter(request => request.path.startsWith(`${path}/grants`) && request.method !== 'GET')).toEqual([]);

            refused = false;
            await act(async () => { await save('Corrected title'); });
            expect(getTitle()?.label).toBe('Corrected title');
            expect(homes.requests.filter(request => request.path === path && request.method === 'PUT').map(request => request.input))
                .toEqual([expect.objectContaining({ expectedVersion: 3 }), expect.objectContaining({ expectedVersion: 3 })]);
            expect(homes.requests.filter(request => request.path.startsWith(`${path}/grants`) && request.method !== 'GET')).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('re-reads the Task after a lost title save answer and explains that the save is uncertain', async () => {
        const url = 'https://task-share-lost-title.test';
        const serverId = await homes.addHome({ name: 'Task title', serverUrl: url, accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, url);
        const { Modal } = await import('@/modal');
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const address = { taskId: 'shared', ownerAccountId: 'owner' };
        const path = '/v1/tasks/owner/shared';
        let resource = TaskResourceV1Schema.parse({
            ...address, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 3,
            content: { t: 'plain', v: { id: 'shared', title: 'Before save', done: false, createdAt: 1, updatedAt: 1 } },
        });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        homes.answer(serverId, `GET ${path}`, { select: () => ({ body: resource }) });
        homes.answer(serverId, `GET ${path}/grants`, { body: { ...address, access: 'owner', grants: [] } });
        homes.answer(serverId, `PUT ${path}`, { select: input => {
            const edit = TaskResourceMutateRequestV1Schema.parse(input);
            resource = TaskResourceV1Schema.parse({ ...resource, version: 4, content: edit.content });
            return { dispatchThenFail: true };
        } });
        const hook = await renderHook(() => useTaskShareController({ ...address, scope: { serverId, accountId: 'owner' } }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().editTitle).toBeTypeOf('function'));
            await act(async () => { hook.getCurrent().editTitle?.(); });
            const options = vi.mocked(Modal.prompt).mock.lastCall?.[2];
            const save = options?.beforeConfirm;
            if (!save) throw new Error('Expected the title prompt');
            const requestOffset = homes.requests.length;
            await act(async () => {
                await save('Saved on the Home').then(
                    () => { throw new Error('Expected an uncertain save'); },
                    error => expect(options.describeFailure?.(error)).toBe(t('sessionBoard.mutation.outcomeUnknown')),
                );
            });
            expect(hook.getCurrent().disclosure?.title).toBe('Saved on the Home');
            expect(homes.requests.slice(requestOffset).filter(request => request.path === path).map(({ method }) => method))
                .toEqual(['GET', 'PUT', 'GET']);
        } finally { await hook.unmount(); }
    });

    it('edits the title in the same window after the first E2EE share promotes the Task', async () => {
        const { encodeBase64 } = await import('@/encryption/base64');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const { serveItemShareRecord } = await import('@/dev/testkit/harness/itemShareRecordHome');
        const { TaskAccessGrantSetRequestV1Schema, TaskAccessRecipientCensusResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const { Modal } = await import('@/modal');
        const { sync } = await import('@/sync/sync');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const secret = new Uint8Array(32).fill(17);
        const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        const url = 'https://task-share-promote.test', homeId = 'srv_task_share_promote';
        const serverId = await homes.addHome({ name: 'Encrypted Tasks', serverUrl: url, serverIdentityId: homeId, accountId: 'owner',
            currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
        await restoreHome(serverId, url);
        const encryption = sync.encryption;
        if (!encryption) throw new Error('Expected restored E2EE Account');
        const owner = await makeSignedAccountResourceRecipient({ homeId, accountId: 'owner', recoverySecret: secret });
        const address = { taskId: 'shared', ownerAccountId: 'owner' };
        const path = '/v1/tasks/owner/shared';
        const task = { id: 'shared', title: 'Before promotion', done: false, createdAt: 1, updatedAt: 1 };
        const principal = { kind: 'account', accountId: 'peer' } as const;
        const grant = { principal, accessLevel: 'view', createdByAccountId: 'owner', createdAt: 1, display: { name: 'Peer' } };
        let resource = TaskResourceV1Schema.parse({ ...address, access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: null,
            version: 3, content: { t: 'encrypted', c: await encryption.encryptRaw(task) } });
        serveItemShareRecord(homes, serverId, 'task');
        homes.answer(serverId, `GET ${path}`, { select: () => ({ body: resource }) });
        homes.answer(serverId, `GET ${path}/grants`, { select: () => ({
            body: { ...address, access: 'owner', grants: resource.encryptedDataKey ? [grant] : [] },
        }) });
        homes.answer(serverId, `POST ${path}/recipients/census`, { body: TaskAccessRecipientCensusResponseV1Schema.parse({
            ...address, access: 'owner', encryptionMode: 'e2ee', dataEncryptionKey: null, callerDataEncryptionKey: null,
            recipients: [{ recipientAccountId: 'owner', contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                ...owner.projection, contentPublicKeyFingerprint: owner.verified.bindingFingerprint, encryptedDataKey: null,
                recipientContentPublicKeyFingerprint: null }],
        }) });
        homes.answer(serverId, `PUT ${path}/grants`, { select: input => {
            const { promotion } = TaskAccessGrantSetRequestV1Schema.parse(input);
            if (!promotion || promotion.expectedVersion !== resource.version) throw new Error('Expected first-share promotion');
            resource = TaskResourceV1Schema.parse({ ...resource, version: 4, content: promotion.content,
                encryptedDataKey: promotion.ownerKeyEnvelope.encryptedDataKey });
            return { body: { changed: true } };
        } });
        homes.answer(serverId, `PUT ${path}`, { select: input => {
            const edit = TaskResourceMutateRequestV1Schema.parse(input);
            if (edit.expectedVersion !== resource.version) return { status: 409, body: { error: 'task_version_conflict' } };
            resource = TaskResourceV1Schema.parse({ ...resource, version: 5, content: edit.content });
            return { body: resource };
        } });
        const hook = await renderHook(() => useTaskShareController({ ...address, scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' } }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().editTitle).toBeTypeOf('function'));
            await act(async () => { hook.getCurrent().actions.addPrincipal(principal); });
            await vi.waitFor(() => {
                const requests = homes.requests.filter(request => request.path.startsWith(path)).map(({ method, path }) => `${method} ${path}`);
                expect(hook.getCurrent().model.grants, requests.join(', ')).toHaveLength(1);
            });
            await act(async () => { hook.getCurrent().editTitle?.(); });
            const save = vi.mocked(Modal.prompt).mock.lastCall?.[2]?.beforeConfirm;
            if (!save) throw new Error('Expected the title prompt');
            await act(async () => { await save('After promotion'); });
            expect(hook.getCurrent().disclosure?.title).toBe('After promotion');
        } finally { await hook.unmount(); }
    });

    it('previews the recipient’s Task without the owner’s private references', async () => {
        const url = 'https://task-share-preview.test';
        const serverId = await homes.addHome({ name: 'Task preview', serverUrl: url, accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, url);
        const { executeInternalTaskHostAction } = await import('./internalTaskAction');
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const address = { taskId: 'shared', ownerAccountId: 'owner' };
        const path = '/v1/tasks/owner/shared';
        const completedBy = { kind: 'session', sessionId: 'private-finisher' } as const;
        const resource = TaskResourceV1Schema.parse({ ...address, version: 3, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
            content: { t: 'plain', v: { id: 'shared', title: 'Shared Task', notes: 'Shareable notes', done: true, state: 'completed',
                completedAt: 2, completedBy, createdAt: 1, updatedAt: 2, createdBy: 'owner', group: true, parentId: 'private-parent',
                planOrigin: { sessionId: 'private-lead', source: { kind: 'plan_run', id: 'plan' }, digest: 'saved' } } } });
        const parent = TaskResourceV1Schema.parse({ ...resource, taskId: 'private-parent', content: { t: 'plain',
            v: { id: 'private-parent', title: 'Private parent', done: false, createdAt: 1, updatedAt: 1 } } });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        homes.answer(serverId, 'GET /v1/tasks', { body: { tasks: [resource, parent] } });
        homes.answer(serverId, `GET ${path}`, { body: resource });
        homes.answer(serverId, `GET ${path}/grants`, { body: { ...address, access: 'owner', grants: [] } });
        const ownerRead = await executeInternalTaskHostAction({ actionId: 'tasks.internal.read', input: address });
        expect(ownerRead).toMatchObject({ status: 'applied', todo: { savedLeadSessionId: 'private-lead', completedBy, parentId: 'private-parent' } });
        const hook = await renderHook(() => useTaskShareController({ ...address, scope: { serverId, accountId: 'owner' } }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().disclosure).toMatchObject({ title: 'Shared Task', notes: 'Shareable notes' }));
            const preview = hook.getCurrent().disclosure;
            expect([preview?.savedLeadSessionId, preview?.completedBy, preview?.parentId]).toEqual([undefined, undefined, undefined]);
        } finally { await hook.unmount(); }
    });

    it.each([null, 'view'] as const)('removes title editing when the viewer’s surviving access is %s', async survivingAccess => {
        const url = 'https://task-share-revoke.test';
        const serverId = await homes.addHome({ name: 'Task access', serverUrl: url, accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, url);
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const address = { taskId: 'shared', ownerAccountId: 'other' };
        const principal = { kind: 'account', accountId: 'owner' } as const;
        const path = '/v1/tasks/other/shared';
        let revoked = false;
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        const task = TaskResourceV1Schema.parse({
            ...address, access: 'admin', encryptionMode: 'plain', encryptedDataKey: null, version: 3,
            content: { t: 'plain', v: { id: 'shared', title: 'Previously readable', done: false, createdAt: 1, updatedAt: 1 } },
        });
        homes.answer(serverId, `GET ${path}`, { body: task });
        homes.answer(serverId, 'GET /v1/tasks', { select: () => ({
            body: { tasks: revoked
                ? survivingAccess === null ? [] : [{ ...task, access: survivingAccess }]
                : [task] },
        }) });
        homes.answer(serverId, `GET ${path}/grants`, { select: () => revoked
            ? survivingAccess === null
                ? { status: 404, body: { error: 'task_not_found' } }
                : { body: { ...address, access: survivingAccess, grants: [] } }
            : { body: { ...address, access: 'admin', ownerDisplayName: 'Olga', grants: [
                { principal, accessLevel: 'admin', createdByAccountId: 'other', createdAt: 1, display: { name: 'Viewer' } },
            ] } },
        });
        homes.answer(serverId, `DELETE ${path}/grants`, { select: () => {
            revoked = true;
            return { body: { changed: true } };
        } });
        const hook = await renderHook(() => useTaskShareController({ ...address, scope: { serverId, accountId: 'owner' } }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().disclosure?.title).toBe('Previously readable'));
            expect(hook.getCurrent().editTitle).toBeTypeOf('function');
            expect(hook.getCurrent().model.grants).toHaveLength(1);
            expect(hook.getCurrent().model.owner?.principal).toMatchObject({ ref: { kind: 'account', accountId: 'other' }, displayName: 'Olga' });
            await act(async () => { hook.getCurrent().actions.requestRemove(principal); });
            await act(async () => { hook.getCurrent().actions.confirmRemove(principal); });
            await vi.waitFor(() => expect(hook.getCurrent().model.grants).toEqual([]));
            if (survivingAccess === null) {
                expect(hook.getCurrent().issue?.code).toBe('task_access_revoked');
                expect(hook.getCurrent().disclosure).toBeNull();
            } else {
                expect(hook.getCurrent().disclosure?.title).toBe('Previously readable');
            }
            expect(hook.getCurrent().editTitle).toBeUndefined();
        } finally { await hook.unmount(); }
    });

    it.each(['lowered', 'removed'] as const)('says why a title is refused once somebody else has %s the right, and follows it', async change => {
        const url = 'https://task-share-title-refused.test';
        const serverId = await homes.addHome({ name: 'Task title', serverUrl: url, accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, url);
        const { Modal } = await import('@/modal');
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const address = { taskId: 'shared', ownerAccountId: 'other' };
        const path = '/v1/tasks/other/shared';
        const gone = { status: 404, body: { error: 'task_not_found' } };
        const task = TaskResourceV1Schema.parse({
            ...address, access: 'edit', encryptionMode: 'plain', encryptedDataKey: null, version: 3,
            content: { t: 'plain', v: { id: 'shared', title: 'Longer sticks', done: false, createdAt: 1, updatedAt: 1 } },
        });
        let access: 'edit' | 'view' | null = 'edit';
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        homes.answer(serverId, 'GET /v1/tasks', { select: () => ({ body: { tasks: access === null ? [] : [{ ...task, access }] } }) });
        homes.answer(serverId, `GET ${path}`, { select: () => access === null ? gone : { body: { ...task, access } } });
        homes.answer(serverId, `GET ${path}/grants`, { select: () => access === null ? gone : { body: { ...address, access, grants: [] } } });
        homes.answer(serverId, `PUT ${path}`, { select: () => gone });
        const hook = await renderHook(() => useTaskShareController({ ...address, scope: { serverId, accountId: 'owner' } }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().editTitle).toBeTypeOf('function'));
            await act(async () => { hook.getCurrent().editTitle?.(); });
            const options = vi.mocked(Modal.prompt).mock.lastCall?.[2];
            const save = options?.beforeConfirm;
            if (!save) throw new Error('Expected the title prompt');
            access = change === 'lowered' ? 'view' : null;
            await act(async () => {
                await save('Tom tries it').then(
                    () => { throw new Error('Expected a refused save'); },
                    error => expect(options.describeFailure?.(error))
                        .toBe(change === 'lowered' ? t('errors.permissionDenied') : t('shareSheet.tasks.errors.notFound')),
                );
            });
            await vi.waitFor(() => expect(hook.getCurrent().editTitle).toBeUndefined());
        } finally { await hook.unmount(); }
    });

    it.each(['change', 'reopen'] as const)('leaves a failed first inventory unavailable until a %s', async retry => {
        const work = await openDiscussionTaskInventory();
        work.fail(true);
        let hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('unavailable'));
            expect(work.reads).toEqual([null]);
            work.fail(false);
            if (retry === 'reopen') {
                await hook.unmount();
                hook = await work.mount();
            } else {
                await work.publish('linked');
            }
            await vi.waitFor(() => expect(hook.getCurrent().tasks.map(task => task.title)).toEqual(['Linked Task']));
            expect(work.reads).toEqual([null, null]);
        } finally { await hook.unmount(); }
    });

    it('re-reads every affected Task when a second change supersedes an in-flight reply', async () => {
        const work = await openDiscussionTaskInventory();
        const hook = await work.mount();
        let release!: () => void;
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            work.holdNext(new Promise<void>(resolve => { release = resolve; }));
            work.answerLinked('Superseded reply');
            await work.publish('linked');
            await vi.waitFor(() => expect(work.reads).toEqual([null, ['linked']]));
            work.answerLinked('Newest reply');
            work.answerLinked('Other changed Task', 'elsewhere');
            await work.publish('elsewhere');
            expect(work.reads).toEqual([null, ['linked']]);
            expect(hook.getCurrent().tasks.map(task => task.title)).toEqual(['Linked Task']);
            await act(async () => { release(); });
            await vi.waitFor(() => expect(hook.getCurrent().tasks.map(task => task.title).sort())
                .toEqual(['Newest reply', 'Other changed Task']));
            expect(work.reads).toEqual([null, ['linked'], ['linked', 'elsewhere']]);
        } finally { release?.(); await hook.unmount(); }
    });

    it('refreshes missed changes on the next opening after a reconnect with no Discussion open', async () => {
        const work = await openDiscussionTaskInventory();
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        let hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            await hook.unmount();
            work.remove();
            publishHomeAccountChange(work.serverId, undefined, { source: 'connected', changesCatchUp: true });
            expect(work.reads).toEqual([null]);
            hook = await work.mount();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', tasks: [] }));
            expect(work.reads).toEqual([null, null]);
        } finally { await hook.unmount(); }
    });

    it.each(['open', 'closed'] as const)('shows a Team Task after this Account joins the Team with the Discussion %s', async discussion => {
        const work = await openDiscussionTaskInventory();
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        let hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().tasks.map(task => task.title)).toEqual(['Linked Task']));
            if (discussion === 'closed') await hook.unmount();
            work.answerLinked('Team Task', 'team-task', 'colleague');
            await act(async () => { publishHomeAccountChange(work.serverId, ['self'], { changeKinds: ['account'] }); });
            expect(work.reads).toEqual([null]);
            await act(async () => { publishHomeAccountChange(work.serverId, ['teams'], { changeKinds: ['account'] }); });
            if (discussion === 'closed') {
                expect(work.reads).toEqual([null]);
                hook = await work.mount();
            }
            await vi.waitFor(() => expect(hook.getCurrent().tasks.map(task => task.title).sort()).toEqual(['Linked Task', 'Team Task']));
            expect(work.reads).toEqual([null, null]);
        } finally { await hook.unmount(); }
    });

    it('evicts a Task absent from a selected reply and preserves other readable Tasks', async () => {
        const work = await openDiscussionTaskInventory();
        work.answerLinked('Second readable Task', 'elsewhere');
        const hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().tasks).toHaveLength(2));
            work.remove();
            await work.publish('linked');
            await vi.waitFor(() => expect(hook.getCurrent().tasks.map(task => task.title)).toEqual(['Second readable Task']));
            expect(work.reads).toEqual([null, ['linked']]);
        } finally { await hook.unmount(); }
    });

    it('keeps the linked Tasks on screen when a later read fails, and reads the whole list with the next change', async () => {
        const work = await openDiscussionTaskInventory();
        const hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            work.fail(true);
            await work.publish('linked');
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'unavailable', tasks: [{ title: 'Linked Task' }] }));
            work.fail(false);
            work.answerLinked('Renamed meanwhile');
            await work.publish('elsewhere');
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', tasks: [{ title: 'Renamed meanwhile' }] }));
            expect(work.reads).toEqual([null, ['linked'], null]);
        } finally { await hook.unmount(); }
    });

    it('uses the existing broad read after a Home refuses selection', async () => {
        const work = await openDiscussionTaskInventory();
        work.legacy();
        const hook = await work.mount();
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
            work.answerLinked('Updated on older Home');
            await work.publish('linked');
            await vi.waitFor(() => expect(hook.getCurrent().tasks.map(task => task.title)).toEqual(['Updated on older Home']));
            work.remove();
            await work.publish('linked');
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'ready', tasks: [] }));
            expect(work.reads).toEqual([null, ['linked'], null, null]);
        } finally { await hook.unmount(); }
    });

    it('drops an in-flight inventory at Account retirement and gives the next Account its own read', async () => {
        const work = await openDiscussionTaskInventory();
        let release!: () => void;
        work.holdNext(new Promise<void>(resolve => { release = resolve; }));
        const retired = await work.mount();
        try {
            await vi.waitFor(() => expect(work.reads).toEqual([null]));
            await act(async () => { await homes.switchAccount(work.serverId, 'successor', { currentAccount: true }); });
            const lifetime = work.captureActiveServerAccountScopeLifetime();
            expect(lifetime?.scope.accountId).toBe('successor');
            if (!lifetime) throw new Error('Expected successor Account lifetime');
            work.answerLinked('Successor Task', 'linked', 'successor');
            const successor = await work.mount(lifetime);
            try {
                await vi.waitFor(() => expect(successor.getCurrent().tasks.map(task => task.title)).toEqual(['Successor Task']));
                await act(async () => { release(); });
                expect(retired.getCurrent()).toEqual({ status: 'idle', tasks: [] });
                expect(successor.getCurrent().tasks.map(task => task.title)).toEqual(['Successor Task']);
                expect(work.reads).toEqual([null, null]);
            } finally { await successor.unmount(); }
        } finally { release(); await retired.unmount(); }
    });

    it('lists tasks using the admitted Home and Account while another Home is active', async () => {
        const activeServerId = await homes.addHome({ name: 'Active Home', serverUrl: 'https://task-active.test', accountId: 'owner', currentAccount: true });
        await restoreHome(activeServerId, 'https://task-active.test');
        const serverId = await homes.addHome({ name: 'Addressed Home', serverUrl: 'https://task-addressed.test', accountId: 'addressed', currentAccount: true, active: false });
        for (const [homeId, accountId, title] of [
            [activeServerId, 'owner', 'Active task'], [serverId, 'addressed', 'Addressed task'],
        ] as const) {
            homes.answer(homeId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: [{
                ownerAccountId: accountId, taskId: 'same', access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
                content: { t: 'plain', v: { id: 'same', title, done: false, createdAt: 1, updatedAt: 1 } },
            }] }) });
            homes.answer(homeId, 'POST /v1/kv/bulk', { body: { values: [] } });
        }
        const { scopedHomeActionExecutor } = await import('./scopedHomeActionExecutor');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const scope = { serverId, accountId: 'addressed' };
        const execute = scopedHomeActionExecutor(scope);
        await expect(execute('tasks.internal.list', {}, { surface: 'ui', authority: 'present_user' })).resolves.toMatchObject({
            ok: true, result: { status: 'ok', scope, todos: [{ ownerAccountId: 'addressed', title: 'Addressed task' }] },
        });
        expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: activeServerId, accountId: 'owner' });
    });

    it('lists shared tasks, edits their owner row, and keeps the legacy own TodoState free of collaborator rows', async () => {
        const serverId = await homes.addHome({ name: 'Shared Task Home', serverUrl: 'https://task-shared.test', accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, 'https://task-shared.test');
        const scope = { serverId, accountId: 'owner' };
        const own = { id: 'same', title: 'Own task', done: false, createdAt: 1, updatedAt: 1 };
        let shared = TaskResourceV1Schema.parse({ ownerAccountId: 'other', taskId: 'same', access: 'edit', encryptionMode: 'plain',
            encryptedDataKey: null, version: 3, content: { t: 'plain', v: { ...own, title: 'Other task' } } });
        homes.answer(serverId, 'GET /v1/tasks', { select: () => ({ body: TaskResourcesListResponseV1Schema.parse({ tasks: [
            { ...shared, ownerAccountId: 'owner', access: 'owner', content: { t: 'plain', v: own }, version: 2 }, shared,
        ] }) }) });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [{ key: 'todo.index', version: 1,
            value: Buffer.from(JSON.stringify({ t: 'plain', v: { undoneOrder: ['same'], completedOrder: [] } })).toString('base64') }] } });
        homes.answer(serverId, 'GET /v1/tasks/other/same', { select: () => ({ body: shared }) });
        homes.answer(serverId, 'PUT /v1/tasks/other/same', { select: input => {
            const mutation = TaskResourceMutateRequestV1Schema.parse(input);
            expect(mutation.expectedVersion).toBe(3);
            shared = TaskResourceV1Schema.parse({ ...shared, content: mutation.content, version: 4 });
            return { body: shared };
        } });
        const { executeInternalTaskHostAction } = await import('./internalTaskAction');
        expect(await executeInternalTaskHostAction({ actionId: 'tasks.internal.list', input: {} })).toMatchObject({ status: 'ok',
            todos: [{ ownerAccountId: 'owner', title: 'Own task' }, { ownerAccountId: 'other', title: 'Other task' }] });
        expect(await executeInternalTaskHostAction({ actionId: 'tasks.internal.edit', input: { scope, ownerAccountId: 'other', taskId: 'same', fields: { title: 'Shared edit' } } }))
            .toMatchObject({ status: 'applied', todo: { title: 'Shared edit', ownerAccountId: 'other' } });
        const { sync } = await import('@/sync/sync');
        const { fetchTodos } = await import('@/sync/domains/todos/todoOps');
        const credentials = sync.getCredentials(); if (!credentials) throw new Error('Expected current Account');
        expect(await fetchTodos(credentials)).toMatchObject({ todos: { same: own }, undoneOrder: ['same'], versions: { 'todo.same': 2 } });
        expect(homes.requests.filter(request => request.method === 'POST' && new URL(request.path, request.serverUrl).pathname === '/v1/kv')).toHaveLength(0);
    });
    it('feeds acknowledged grant readiness through the loaded share controller without a census fan-out', async () => {
        const serverId = await homes.addHome({ name: 'Task Share Home', serverUrl: 'https://task-readiness.test', accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, 'https://task-readiness.test');
        const { TaskAccessGrantsListResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
        const readiness = { readyCount: 1, pendingCount: 2, unavailableCounts: {
            plain_account: 1, encryption_setup_required: 1, encryption_inconsistent: 1,
        } };
        const address = { ownerAccountId: 'other', taskId: 'shared' };
        homes.answer(serverId, 'GET /v1/tasks/other/shared/grants', { body: TaskAccessGrantsListResponseV1Schema.parse({
            ...address, access: 'view', grants: [{ principal: { kind: 'team', teamId: 'core' }, accessLevel: 'view',
                createdByAccountId: 'other', createdAt: 1, display: { name: 'Core' }, readiness }],
        }) });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        const about = { source: { pluginId: 'happier.scm.forge.github', localId: 'github-forge' },
            kindId: 'issue', collisionScope: 'github:8815', entryId: '42' };
        const results = [{ artifactId: 'owner-private-artifact', bodyVersion: 3 }];
        homes.answer(serverId, 'GET /v1/tasks/other/shared', { body: TaskResourceV1Schema.parse({ ...address,
            access: 'view', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
            content: { t: 'plain', v: { id: 'shared', title: 'Shared task', done: false, createdAt: 1, updatedAt: 1, about, results } },
        }) });
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const hook = await renderHook(() => useTaskShareController({ ...address, scope: { serverId, accountId: 'owner' } }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().loading).toBe(false));
            expect(hook.getCurrent().model.grants).toHaveLength(1);
            expect(hook.getCurrent().disclosure).toMatchObject({ title: 'Shared task', about, results });
            expect(hook.getCurrent().editTitle).toBeUndefined();
            expect(hook.getCurrent().readiness.get('team:core')).toEqual(readiness);
            expect(homes.requests.filter(request => request.path.includes('/recipients/'))).toHaveLength(0);
            expect(homes.requests.filter(request => request.path === '/v1/tasks/other/shared/grants')).toHaveLength(1);
        } finally { await hook.unmount(); }
    });
    it('keeps a removed person visible for retry while a piece is still shared', async () => {
        const url = 'https://task-share-retry.test';
        const serverId = await homes.addHome({ name: 'Task Share Home', serverUrl: url, accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, url);
        const { TaskAccessGrantsListResponseV1Schema, TaskAccessGrantMutationResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
        const principal = { kind: 'account', accountId: 'sam' } as const;
        const resource = (taskId: string, fields: { group: true } | { parentId: string }) => TaskResourceV1Schema.parse({
            ownerAccountId: 'owner', taskId, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null, version: 1,
            content: { t: 'plain', v: { id: taskId, title: taskId, done: false, createdAt: 1, updatedAt: 1, ...fields } },
        });
        const job = resource('job', { group: true });
        const piece = resource('piece', { parentId: 'job' });
        homes.answer(serverId, 'GET /v1/tasks/owner/job', { body: job });
        homes.answer(serverId, 'GET /v1/tasks', { body: TaskResourcesListResponseV1Schema.parse({ tasks: [job, piece] }) });
        const shared = new Set(['job', 'piece']);
        let failPiece = true;
        for (const taskId of shared) {
            homes.answer(serverId, `GET /v1/tasks/owner/${taskId}/grants`, { select: () => ({ body: TaskAccessGrantsListResponseV1Schema.parse({
                ownerAccountId: 'owner', taskId, access: 'owner', grants: shared.has(taskId)
                    ? [{ principal, accessLevel: 'edit', display: { name: 'Sam' }, createdByAccountId: 'owner', createdAt: 1 }] : [],
            }) }) });
            homes.answer(serverId, `DELETE /v1/tasks/owner/${taskId}/grants`, { select: () => {
                if (taskId === 'piece' && failPiece) return { status: 503, body: { error: 'task_storage_unavailable' } };
                return { body: TaskAccessGrantMutationResponseV1Schema.parse({ changed: shared.delete(taskId) }) };
            } });
        }
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const hook = await renderHook(() => useTaskShareController({ ownerAccountId: 'owner', taskId: 'job', scope }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().model.grants).toHaveLength(1));
            await act(async () => { hook.getCurrent().actions.requestRemove(principal); });
            await act(async () => { hook.getCurrent().actions.confirmRemove(principal); });
            const { t } = await import('@/text');
            await vi.waitFor(() => expect(hook.getCurrent().model.grants[0]).toMatchObject({
                grant: principal, operation: { kind: 'error', error: {
                    message: t('shareSheet.tasks.errors.piecesStillShared', { count: 1 }), retryable: true,
                } },
            }));
            expect([...shared]).toEqual(['piece']);
            failPiece = false;
            await act(async () => { hook.getCurrent().actions.retryMutation(principal); });
            await vi.waitFor(() => expect(hook.getCurrent().model.grants).toHaveLength(0));
            expect([...shared]).toEqual([]);
        } finally { await hook.unmount(); }
    });
    it.each([false, true])('publishes acknowledged Task readiness after Send keys (commit succeeds: %s)', async succeeds => {
        const { default: nacl } = await import('tweetnacl');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { makeSignedAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const { signAccountContentKeyBindingV1 } = await import('@happier-dev/protocol/crypto/accountContentKeyBindingV1');
        const { summarizeResourceRecipientReadinessV1 } = await import('@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1');
        const { TaskAccessGrantsListResponseV1Schema, TaskAccessRecipientCensusResponseV1Schema,
            TaskRecipientKeyEnvelopeCommitInputV1Schema, TaskRecipientKeyEnvelopeCommitResponseV1Schema } = await import('@happier-dev/protocol/actions/internalTaskActions');
        const secret = new Uint8Array(32).fill(17);
        const credentials = { token: createAccountTokenForTests('owner', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        const url = `https://task-send-keys-${succeeds}.test`, homeId = `srv_task_send_keys_${succeeds}`;
        // The Home names each person with the signed recipient their key is sealed to.
        const peerRecipient = await makeSignedAccountResourceRecipient({ homeId, accountId: 'peer', recoverySecret: new Uint8Array(32).fill(18) });
        const serverId = await homes.addHome({ name: 'Task keys', serverUrl: url, serverIdentityId: homeId, accountId: 'owner', currentAccount: true,
            accountEncryptionMode: 'e2ee', credentials });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
        await restoreHome(serverId, url);
        const { sync } = await import('@/sync/sync');
        const encryption = sync.encryption;
        if (!encryption) throw new Error('Expected restored E2EE Account');
        const key = nacl.randomBytes(32);
        const ownerEnvelope = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'task' }), 'base64');
        const signing = nacl.sign.keyPair();
        const peerKey = nacl.box.keyPair();
        let peerEnvelope: string | null = null;
        const address = { ownerAccountId: 'owner', taskId: 'shared' };
        const recipients = () => TaskAccessRecipientCensusResponseV1Schema.parse({ ...address, access: 'owner', encryptionMode: 'e2ee',
            dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope, recipients: [
                { recipientAccountId: 'peer', contentKey: { status: 'available', accountSigningPublicKey: Buffer.from(signing.publicKey).toString('hex'),
                    contentPublicKey: encodeBase64(peerKey.publicKey, 'base64'), contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: signing.secretKey, contentPublicKey: peerKey.publicKey }), 'base64') },
                    ...peerRecipient.projection,
                    contentPublicKeyFingerprint: peerRecipient.verified.bindingFingerprint, encryptedDataKey: peerEnvelope, recipientContentPublicKeyFingerprint: peerEnvelope ? peerRecipient.verified.bindingFingerprint : null },
                { recipientAccountId: 'plain-peer', contentKey: { status: 'unavailable', reason: 'plain_account' }, contentPublicKeyFingerprint: null,
                    encryptedDataKey: null, recipientContentPublicKeyFingerprint: null },
            ] });
        const readiness = () => summarizeResourceRecipientReadinessV1('e2ee', recipients().recipients);
        homes.answer(serverId, 'GET /v1/tasks/owner/shared/grants', { select: () => ({ body: TaskAccessGrantsListResponseV1Schema.parse({
            ...address, access: 'owner', grants: [{ principal: { kind: 'team', teamId: 'core' }, accessLevel: 'view',
                createdByAccountId: 'owner', createdAt: 1, display: { name: 'Core' }, readiness: readiness() }],
        }) }) });
        const { createUiTaskResourceCrypto } = await import('@/sync/encryption/taskResourceCrypto');
        const crypto = createUiTaskResourceCrypto(encryption, { serverId, accountId: 'owner' });
        homes.answer(serverId, 'GET /v1/tasks/owner/shared', { body: TaskResourceV1Schema.parse({ ...address,
            access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: ownerEnvelope, version: 1,
            content: { t: 'encrypted', k: 'task', c: await crypto.seal({ id: 'shared', title: 'Shared task', done: false, createdAt: 1, updatedAt: 1 }, key) },
        }) });
        homes.answer(serverId, 'POST /v1/tasks/owner/shared/recipients/census', { select: () => ({ body: recipients() }) });
        homes.answer(serverId, 'POST /v1/tasks/owner/shared/recipients/commit', { select: input => {
            const commit = TaskRecipientKeyEnvelopeCommitInputV1Schema.parse(input);
            if (!succeeds) return { status: 403, body: { error: 'task_access_forbidden' } };
            peerEnvelope = commit.recipientKeyEnvelopes.find(row => row.recipientAccountId === 'peer')?.encryptedDataKey ?? null;
            return { body: TaskRecipientKeyEnvelopeCommitResponseV1Schema.parse({ appliedRecipientAccountIds: ['peer'], skippedRecipientAccountIds: [] }) };
        } });
        const { serveItemShareRecord } = await import('@/dev/testkit/harness/itemShareRecordHome');
        serveItemShareRecord(homes, serverId, 'task');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { useTaskShareController } = await import('@/components/sharing/tasks/useTaskShareController');
        const { createTaskShareAdapter } = await import('@/components/sharing/tasks/taskShareAdapter');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
        const hook = await renderHook(() => useTaskShareController({ ...address, scope }), {
            wrapper: props => React.createElement(InjectedAuthProvider, { credentials, children: props.children }),
        });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().sendKeys).toBeTypeOf('function'));
            expect(hook.getCurrent().readiness.get('team:core')).toMatchObject({ readyCount: 0, pendingCount: 1 });
            const grantReads = homes.requests.filter(request => request.path === '/v1/tasks/owner/shared/grants').length;
            await act(async () => { hook.getCurrent().sendKeys?.(); });
            await vi.waitFor(() => expect(homes.requests.filter(request => request.path === '/v1/tasks/owner/shared/recipients/commit')).toHaveLength(1));
            // The sheet lists the Team, so pressing records it before anybody gets a key.
            expect(homes.requests.map(request => new URL(request.path, request.serverUrl).pathname)
                .filter(path => path === '/v1/kv' || path.endsWith('/recipients/commit'))).toEqual(['/v1/kv', '/v1/tasks/owner/shared/recipients/commit']);
            await vi.waitFor(() => expect(hook.getCurrent().sendingKeys).toBe(false));
            const current = hook.getCurrent();
            expect(current.readiness.get('team:core')).toEqual(readiness());
            expect(homes.requests.filter(request => request.path === '/v1/tasks/owner/shared/grants')).toHaveLength(grantReads + (succeeds ? 1 : 0));
            const adapter = createTaskShareAdapter({ ...current, readOnly: false });
            const { t } = await import('@/text');
            expect(adapter.principalTags?.(current.model.grants[0]!.principal)).toEqual(succeeds
                ? [t('status.ready'), t('shareSheet.tasks.readiness.homeManaged')]
                : [t('shareSheet.tasks.readiness.membersKeysPending', { count: 1 }), t('shareSheet.tasks.readiness.homeManaged')]);
        } finally { await hook.unmount(); }
    });
    it('captures credentials once rather than reevaluating the live bearer through an admitted read', async () => {
        const serverId = await homes.addHome({ name: 'Task Home', serverUrl: 'https://task-admission.test', accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, 'https://task-admission.test');
        homes.answer(serverId, 'GET /v1/kv', { body: { items: [] } });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        const { sync } = await import('@/sync/sync');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId, accountId: 'owner' });
        expect(sync.getCredentials()).not.toBeNull();
        // Call-through measurement: Sync, Account-mode admission, protocol and KV logic stay real.
        const captured = vi.spyOn(sync, 'getCredentials');
        const { executeInternalTaskHostAction } = await import('./internalTaskAction');
        const result = await executeInternalTaskHostAction({ actionId: 'tasks.internal.list', input: {} });
        expect(result).toEqual({ status: 'ok', scope: { serverId, accountId: 'owner' }, todos: [], undoneOrder: [], completedOrder: [], labelCatalog: [] });
        expect(homes.requests.filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/kv')).toHaveLength(1);
        expect(captured).toHaveBeenCalledTimes(1);
    });

    it.each(['caller', 'account', 'home'] as const)('keeps %s lifetime cancellation while the admitted response body is pending', async change => {
        const serverId = await homes.addHome({ name: 'Task Home', serverUrl: 'https://task-lifetime.test', accountId: 'owner', currentAccount: true });
        await restoreHome(serverId, 'https://task-lifetime.test');
        const otherHome = change === 'home' ? await homes.addHome({ name: 'Other Home', serverUrl: 'https://task-other.test', accountId: 'other', currentAccount: true, active: false }) : null;
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let admit!: () => void;
        const entered = new Promise<void>(resolve => { admit = resolve; });
        homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
        homes.answer(serverId, 'GET /v1/kv', { select: () => { admit(); return { body: { items: [] }, bodyAfter: held }; } });
        const controller = new AbortController();
        const { executeInternalTaskHostAction } = await import('./internalTaskAction');
        const pending = executeInternalTaskHostAction({ actionId: 'tasks.internal.list', input: {}, signal: controller.signal });
        try {
            await entered;
            if (change === 'caller') controller.abort();
            else if (change === 'account') await homes.switchAccount(serverId, 'successor', { currentAccount: true });
            else {
                const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
                await setActiveServerId(otherHome!, { scope: 'device' });
            }
            release();
            expect(await pending).not.toHaveProperty('status', 'ok');
            expect(homes.requests.filter(request => new URL(request.path, request.serverUrl).pathname === '/v1/kv')).toHaveLength(1);
        } finally { release(); await pending; }
    });
});
