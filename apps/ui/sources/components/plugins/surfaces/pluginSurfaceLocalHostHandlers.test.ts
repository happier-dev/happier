import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1 } from '@happier-dev/triage-protocol/v1';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactReadBatchHttpResponse, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { readCurrentDiscussionComposer } from '@/components/discussions/useDiscussionDraft';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { t } from '@/text';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import type { ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { router } from 'expo-router';
import { readReviewTaskRouteParam } from '@/components/artifacts/artifactViewRoute';
import { expect, it, vi } from 'vitest';

import { createConsoleDeviceStorage } from '../../../../../../packages/plugins/database-workbench/src/ui/consoleDeviceStorage';
import { createConsoleState } from '../../../../../../packages/plugins/database-workbench/src/ui/consoleState';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { Modal } from '@/modal/ModalManager';
import type { ModalShowConfig } from '@/modal/types';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { createCanonicalPluginReactNativeHostApiAdapter } from '../reactNative/hostApi';
import { createPluginSurfaceHostApi } from './createPluginSurfaceHostApi';
import { createPluginSurfaceLocalHostHandlers } from './pluginSurfaceLocalHostHandlers';
import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import { showViewCheckSheet } from '@/components/workflows/checks/ViewCheckSheet';
import { storage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { registerSessionPresentationOnlyTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';

vi.mock('@/components/sharing/documents/showDocumentShareSheet', () => ({ showDocumentShareSheet: vi.fn() }));
vi.mock('@/components/workflows/checks/ViewCheckSheet', () => ({ showViewCheckSheet: vi.fn() }));

vi.mock('expo-router', () => ({ router: { push: vi.fn() } }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const workbench: PluginUiSurfaceContextV1 = {
    pluginId: 'com.happier.database-workbench',
    contributionId: 'workbench',
    surfaceId: 'workbench-mount',
    placement: 'appSurface',
    platform: 'web',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
};

it('opens the existing document share sheet for an Artifact admitted in the mounted Home', async () => {
    const scope = { serverId: 'home', accountId: 'author' };
    const executeAction = vi.fn(async (_request: unknown): Promise<{ artifact: ReturnType<typeof ArtifactDocumentV1Schema.parse> | null }> => ({
        artifact: {
            artifactId: 'design-artifact', ownerAccountId: 'author', access: 'owner', publicAudience: 'none',
            storedSizeBytes: 2, header: { kind: 'design_work.v1', title: 'Pricing', reviewQuestion: 'Which photo?' }, provenance: { projectKey: 'project-checkout' }, seq: 1, createdAt: 1, updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion: 1 }, body: '{}',
        },
    }));
    const host = createPluginSurfaceHostApi({ surfaceContext: workbench,
        handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext: workbench, deviceScope: scope, executeAction }) });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface: createPluginSurfaceContextFixture({
            mount: { kind: 'destination', destination: { pluginId: workbench.pluginId, localId: workbench.contributionId }, container: 'appPage' },
            target: { kind: 'app' },
        }),
        requestSurface: workbench, installedMethods: host.installedMethods, handleRequest: host.handleRequest,
    });
    try {
        const intent = { kind: 'artifact', artifactId: 'design-artifact', presentation: 'share', projectSourceId: 'source', photoCount: 3 } as const;
        await adapter.api.openResource(intent);
        expect(executeAction.mock.calls[0]?.[0]).toMatchObject({
            method: 'executeAction', payload: { action: 'artifact.get', input: { artifactId: intent.artifactId, projectSourceId: intent.projectSourceId } },
        });
        expect(showDocumentShareSheet).toHaveBeenCalledWith(expect.objectContaining({
            artifactId: intent.artifactId, kind: 'design_work.v1', name: 'Pricing', scope, projectKey: 'project-checkout',
            designAlbum: { photoCount: 3, reviewQuestion: 'Which photo?' },
        }));
        executeAction.mockResolvedValueOnce({ artifact: null });
        await expect(adapter.api.openResource(intent)).rejects.toMatchObject({ code: 'unavailable' });
        expect(showDocumentShareSheet).toHaveBeenCalledTimes(1);
    } finally {
        adapter.dispose();
        host.dispose?.();
    }
});

it('puts document titles in a returned Task draft even when the App has not opened the documents', async () => {
    const accountId = 'report-author';
    const documents = [['unopened-doc', 'Pricing research'], ['unnamed-doc', null]] as const;
    const rows = new Map<string, ReturnType<typeof createPlainArtifactHttpFixture>>(documents.map(([id, title]) => [
        id, createPlainArtifactHttpFixture({
            id, title, header: { title }, isDecrypted: true, headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1,
        }, accountId),
    ]));
    await prepareSessionDraftPersistenceStorage();
    const homes = await serveActionHomes({
        homes: [
            { key: 'report', serverUrl: 'https://report-draft.test', accountId },
            { key: 'focused', serverUrl: 'https://focused-report-draft.test', accountId: 'other-account' },
        ],
        route: request => {
            if (request.path === '/v1/artifacts/read' && request.home === 'report' && request.accountId === accountId) {
                return createArtifactReadBatchHttpResponse(request.body, artifactId => ({
                    artifactId, ok: true, artifact: rows.get(artifactId), recipientCensus: null,
                }));
            }
            if (request.path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
            return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, {
                method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
            }) ?? undefined;
        },
    });
    try {
        const serverId = homes.homes.report!.id;
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error('Expected the report Home Account');
        const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
        const handlers = createPluginSurfaceLocalHostHandlers({ surfaceContext: workbench, accountLifetime });
        const address = { kind: 'discussion', discussionId: 'report-destination' } as const;
        const taskAttachment = {
            v: 1, instanceId: 'report-task', attachment: TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, key: 'report-task',
            value: { v: 1, entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-report', accountId) },
                sourceInstance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId: '2f1c9b4e-7a55-4a8c-9d2e-0b6f4c3a1d78' } },
            presentation: { label: 'Finished task', typeLabel: 'Task' },
        };
        if (!handlers.openResource) throw new Error('Expected the openResource handler');
        expect(await handlers.openResource({
            version: 1, requestId: 'report', surface: workbench, method: 'openResource',
            payload: { ...address, serverId, reportDraft: { text: 'Finished.', artifactIds: [...rows.keys()], taskAttachment } },
        })).toBeNull();

        const draft = readCurrentDiscussionComposer(accountLifetime.scope, address);
        expect(draft.mentions).toMatchObject([
            { ref: 'artifact:unopened-doc', label: 'Pricing research' },
            { ref: 'artifact:unnamed-doc', label: t('artifacts.untitled') },
        ]);
        expect(homes.httpRequests.filter(request => request.path === '/v1/artifacts/read').map(request => request.body))
            .toEqual([{ artifactIds: [...rows.keys()], projection: 'headers' }]);
    } finally { await homes.dispose(); }
});

it('opens New schedule or a check on the named Data View, only for the Account Workflows shows', async () => {
    const open = async (scope: { serverId: string; accountId: string }, presentation = 'schedule') => {
        const host = createPluginSurfaceHostApi({ surfaceContext: workbench,
            handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext: workbench, deviceScope: scope }) });
        try {
            return await host.handleRequest({ version: 1, requestId: 'schedule', surface: workbench, method: 'openResource',
                payload: { kind: 'artifact', artifactId: 'view-orders', presentation, name: 'Orders per day' } });
        } finally { host.dispose?.(); }
    };
    const push = vi.mocked(router.push);
    push.mockClear();
    const previous = storage.getState();
    const previousHome = getAppliedActiveServerSnapshot();
    const wasAvailable = isAppliedActiveServerRuntimeAvailable();
    const viewer = { serverId: 'home', accountId: 'author' };
    publishAppliedActiveServerSnapshot({ serverId: viewer.serverId, serverUrl: 'https://home.example.test', generation: 1 }, true);
    storage.setState({ profileScope: viewer, settingsScope: viewer });
    try {
        expect(await open({ ...viewer, accountId: 'another' })).toMatchObject({ code: 'unavailable' });
        expect(await open({ ...viewer, accountId: 'another' }, 'check')).toMatchObject({ code: 'unavailable' });
        expect(showViewCheckSheet).not.toHaveBeenCalled();
        expect(await open(viewer, 'check')).toBeNull();
        expect(showViewCheckSheet).toHaveBeenCalledWith({ artifactId: 'view-orders', name: 'Orders per day' });
        expect(push).not.toHaveBeenCalled();
        expect(await open(viewer)).toBeNull();
        expect(push).toHaveBeenCalledWith({ pathname: '/workflows', params: { scheduleView: 'view-orders', scheduleViewName: 'Orders per day' } });
    } finally {
        storage.setState(previous);
        publishAppliedActiveServerSnapshot(previousHome, wasAvailable);
    }
});

it('hangs a hosted frame\'s Share sheet from the button that opened it, mapped through the measured frame', async () => {
    const scope = { serverId: 'home', accountId: 'author' };
    const executeAction = vi.fn(async (_request: unknown) => ({
        artifact: {
            artifactId: 'design-artifact', ownerAccountId: 'author', access: 'owner', publicAudience: 'none',
            storedSizeBytes: 2, header: { kind: 'design_work.v1', title: 'Pricing' }, seq: 1, createdAt: 1, updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion: 1 }, body: '{}',
        },
    }));
    const host = createPluginSurfaceHostApi({ surfaceContext: workbench,
        handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext: workbench, deviceScope: scope, executeAction }) });
    const shown = vi.mocked(showDocumentShareSheet);
    shown.mockClear();
    try {
        // The guest's Share button at (900, 12) in its 1180×760 viewport; the frame sits at (100, 50) in the window.
        const payload = { kind: 'artifact', artifactId: 'design-artifact', presentation: 'share',
            anchor: { rect: { x: 900, y: 12, width: 72, height: 32 }, viewport: { width: 1180, height: 760 } } };
        const request = { version: 1, requestId: 'share', surface: workbench, method: 'openResource', payload } as const;
        await host.handleRequest(request, { getHostedFrameBounds: async () => ({ x: 100, y: 50, width: 1180, height: 760 }) });
        expect(shown.mock.calls[0]?.[0]).toMatchObject({ artifactId: 'design-artifact',
            anchor: { kind: 'rect', rect: { left: 1000, top: 62, width: 72, height: 32 }, coordinateSpace: 'window' } });
        // Without a measured frame (a native mount) the same request keeps the centred card.
        await host.handleRequest({ ...request, requestId: 'share-2' });
        expect(shown.mock.calls[1]?.[0]).not.toHaveProperty('anchor');
    } finally {
        host.dispose?.();
    }
});

it('shows a Board item of the Session a surface is mounted in, and refuses one that is not on that Board', async () => {
    const surface: PluginUiSurfaceContextV1 = { ...workbench, sessionId: 'session-1' };
    const host = createPluginSurfaceHostApi({ surfaceContext: surface,
        handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext: surface, deviceScope: { serverId: 'home', accountId: 'author' } }) });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface: createPluginSurfaceContextFixture({
            mount: { kind: 'destination', destination: { pluginId: surface.pluginId, localId: surface.contributionId }, container: 'detailsTab' },
            target: { kind: 'session', sessionId: 'session-1' },
        }),
        requestSurface: surface, installedMethods: host.installedMethods, handleRequest: host.handleRequest,
    });
    const shown: string[] = [];
    const register = (sessionId: string) => registerSessionPresentationOnlyTarget({ serverId: 'home', sessionId }, {
        isCurrent: () => true,
        applySessionPresentationIntent: intent => {
            if (intent.kind !== 'board.item.reveal' || intent.widgetId !== 'round-1') return { status: 'invalidTarget' };
            shown.push(`${sessionId}/${intent.widgetId}`);
            return { status: 'applied' };
        },
    });
    const unregisterOther = register('session-2');
    const open = (itemId: string) => adapter.api.openResource({ kind: 'session_board_item', itemId });
    try {
        await expect(open('round-1')).rejects.toMatchObject({ code: 'unavailable' });
        const unregister = register('session-1');
        try {
            await open('round-1');
            await expect(open('removed-round')).rejects.toMatchObject({ code: 'unavailable' });
        } finally { unregister(); }
        expect(shown).toEqual(['session-1/round-1']);
    } finally {
        unregisterOther();
        adapter.dispose();
        host.dispose?.();
    }
});

function mountDeviceState(serverId: string, accountId: string, requestSurface = workbench,
    target: ReturnType<typeof createPluginSurfaceContextFixture>['target'] = { kind: 'app' }) {
    const host = createPluginSurfaceHostApi({
        surfaceContext: requestSurface,
        handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext: requestSurface, deviceScope: { serverId, accountId } }),
    });
    const handleRequest = vi.fn(host.handleRequest);
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface: createPluginSurfaceContextFixture({
            mount: { kind: 'destination', destination: { pluginId: requestSurface.pluginId, localId: requestSurface.contributionId },
                container: target.kind === 'app' ? 'appPage' : 'detailsTab' },
            target,
        }),
        requestSurface,
        installedMethods: host.installedMethods,
        handleRequest,
    });
    return {
        api: adapter.api,
        deviceRequests() {
            return handleRequest.mock.calls.flatMap(([request]) => request.method === 'deviceState' ? [request.payload] : []);
        },
        dispose() {
            adapter.dispose();
            host.dispose?.();
        },
    };
}

it('opens the addressed Review for a linked Task in the invoking Home', async () => {
    const mount = mountDeviceState('review-home', 'sender');
    const task = { ownerAccountId: 'task-owner', taskId: 'same/task' };
    vi.mocked(router.push).mockClear();
    try {
        await mount.api.openResource({ kind: 'artifact', artifactId: 'private/review', task });
        const href = vi.mocked(router.push).mock.lastCall?.[0];
        expect(typeof href).toBe('string');
        const reopened = new URL(String(href), 'https://app.test');
        expect(reopened.pathname).toBe('/reviews/private%2Freview');
        expect(Object.fromEntries(reopened.searchParams)).toEqual({
            serverId: 'review-home', taskOwnerAccountId: task.ownerAccountId, taskId: task.taskId,
        });
        expect(readReviewTaskRouteParam(Object.fromEntries(reopened.searchParams))).toEqual(task);
        reopened.searchParams.delete('serverId');
        expect(readReviewTaskRouteParam(Object.fromEntries(reopened.searchParams))).toBeUndefined();
        await expect(mount.api.openResource({ kind: 'artifact', artifactId: 'private/review',
            task: { ...task, taskId: 'index' } })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(router.push).toHaveBeenCalledTimes(1);
    } finally { mount.dispose(); }
});

it('opens the canonical shared folder sheet for the Project mount’s captured Home', async () => {
    const scope = { serverId: 'project-home', accountId: 'project-requester' };
    const folder = { id: 'release-assets', name: 'Release assets' };
    const showModal = vi.fn((_config: ModalShowConfig) => 'shared-folder-share');
    const unregister = Modal.registerProvider({
        showModal,
        hideModal() {},
        hideAllModals() {},
        updateCustomModalProps() {},
    });
    const mount = mountDeviceState(scope.serverId, scope.accountId, workbench, { kind: 'project', projectKey: 'landing' });
    try {
        await mount.api.openResource({ kind: 'artifact_shared_folder', presentation: 'share', folder });
        expect(showModal).toHaveBeenCalledWith(expect.objectContaining({
            type: 'custom',
            chrome: expect.objectContaining({ testID: 'shared-folder-share-modal' }),
            props: expect.objectContaining({ scope, folderId: folder.id }),
        }));
    } finally {
        mount.dispose();
        unregister();
    }
});

it('round-trips a structured Console key through the web mount without sharing drafts across Homes, Accounts or contributions', async () => {
    const key = JSON.stringify(['database-console', 'machine-1', {
        accountId: 'account-1',
        installationId: 'installation-1',
        kind: 'manual',
        projectKey: 'project-1',
        savedSecretId: 'selected',
        workspace: { machineId: 'machine-1', rootPath: '/project', serverId: 'home-1', workspaceId: 'workspace-1' },
    }]);
    const draft = { sql: 'select 1', history: [{ sql: 'select 1' }] };
    const original = mountDeviceState('home-1', 'account-1');
    try {
        await expect(original.api.deviceState({ operation: 'read', key: 'simple-draft' })).resolves.toEqual({ status: 'ready', value: null });
        await expect(original.api.deviceState({ operation: 'read', key })).resolves.toEqual({ status: 'ready', value: null });
        await expect(original.api.deviceState({ operation: 'write', key, value: draft })).resolves.toEqual({ status: 'ready', value: null });
    } finally {
        original.dispose();
    }

    const reopened = mountDeviceState('home-1', 'account-1');
    const anotherHome = mountDeviceState('home-2', 'account-1');
    const anotherAccount = mountDeviceState('home-1', 'account-2');
    const anotherPlugin = mountDeviceState('home-1', 'account-1', { ...workbench, pluginId: 'acme.other' });
    const anotherContribution = mountDeviceState('home-1', 'account-1', { ...workbench, contributionId: 'another-contribution' });
    try {
        await expect(reopened.api.deviceState({ operation: 'read', key })).resolves.toEqual({ status: 'ready', value: draft });
        for (const sibling of [anotherHome, anotherAccount, anotherPlugin, anotherContribution]) {
            await expect(sibling.api.deviceState({ operation: 'read', key })).resolves.toEqual({ status: 'ready', value: null });
        }
        await expect(reopened.api.deviceState({ operation: 'remove', key })).resolves.toEqual({ status: 'ready', value: null });
        await expect(reopened.api.deviceState({ operation: 'read', key })).resolves.toEqual({ status: 'ready', value: null });
    } finally {
        for (const mount of [reopened, anotherHome, anotherAccount, anotherPlugin, anotherContribution]) mount.dispose();
    }
});

it('adopts a legacy Console draft once and shares that target across Project and Session on the same device', async () => {
    const key = JSON.stringify(['database-console', 'machine-1', 'shared-target']);
    const unrelatedKey = JSON.stringify(['database-console', 'machine-1', 'unrelated-target']);
    const draft = { sql: 'select 1', history: [{ sql: 'select 1' }] };
    const next = { sql: 'select 2', history: draft.history };
    const project = mountDeviceState('home-1', 'account-1', { ...workbench, contributionId: 'project' },
        { kind: 'project', projectKey: 'project-1' });
    const session = mountDeviceState('home-1', 'account-1', { ...workbench, contributionId: 'session' },
        { kind: 'session', sessionId: 'session-1' });
    const app = mountDeviceState('home-1', 'account-1');
    const otherHome = mountDeviceState('other-home', 'account-1');
    const otherAccount = mountDeviceState('home-1', 'other-account');
    const otherPlugin = mountDeviceState('home-1', 'account-1', { ...workbench, pluginId: 'acme.other' });
    const shared = { key, scope: 'plugin' } as const;
    try {
        await project.api.deviceState({ operation: 'write', key, value: draft });
        await expect(project.api.deviceState({ operation: 'read', ...shared })).resolves.toEqual({ status: 'ready', value: draft });
        await expect(session.api.deviceState({ operation: 'read', ...shared })).resolves.toEqual({ status: 'ready', value: draft });
        await session.api.deviceState({ operation: 'write', ...shared, value: next });
        await expect(project.api.deviceState({ operation: 'read', ...shared })).resolves.toEqual({ status: 'ready', value: next });
        await expect(app.api.deviceState({ operation: 'read', ...shared })).resolves.toEqual({ status: 'ready', value: next });
        await expect(session.api.deviceState({ operation: 'read', ...shared, key: unrelatedKey })).resolves.toEqual({ status: 'ready', value: null });
        for (const mount of [otherHome, otherAccount, otherPlugin]) {
            await expect(mount.api.deviceState({ operation: 'read', ...shared })).resolves.toEqual({ status: 'ready', value: null });
        }
    } finally {
        for (const mount of [project, session, app, otherHome, otherAccount, otherPlugin]) mount.dispose();
    }
});

it('keeps cleared Console history gone through a second mount, a late draft and reopen', async () => {
    const descriptor = {
        target: { kind: 'worktree', accountId: 'account-1', installationId: 'installation', projectKey: 'project-1',
            workspace: { serverId: 'home-1', machineId: 'machine-1', workspaceId: 'workspace-1', rootPath: '/project' },
            source: { kind: 'service', serviceId: 'console-lifetime', variable: 'DATABASE_URL' } },
        placement: { serverId: 'home-1', accountId: 'account-1', machineId: 'machine-1', installationId: 'installation' },
    } as const;
    const mounts = new Set<ReturnType<typeof mountDeviceState>>();
    function open(surface = workbench, target?: Parameters<typeof mountDeviceState>[3]) {
        const mount = mountDeviceState('home-1', 'account-1', surface, target);
        mounts.add(mount);
        return {
            console: createConsoleState(createConsoleDeviceStorage(mount.api, descriptor)),
            deviceRequests: mount.deviceRequests,
            dispose() { mounts.delete(mount); mount.dispose(); },
        };
    }

    try {
        const project = { ...workbench, contributionId: 'project' };
        const session = { ...workbench, contributionId: 'session' };
        const page = open(project, { kind: 'project', projectKey: 'project-1' });
        const rail = open(session, { kind: 'session', sessionId: 'session-1' });
        await page.console.edit('select initial_draft');
        await page.console.record({ sql: 'select cleared' });
        expect(rail.deviceRequests()).toEqual([]);
        await rail.console.load();
        expect(rail.deviceRequests()).toEqual([expect.objectContaining({ operation: 'read' })]);

        await page.console.edit('select latest_draft');
        await page.console.clearHistory();
        await rail.console.record({ sql: 'select after_clear' });

        page.dispose();
        const reopenedPage = open(project, { kind: 'project', projectKey: 'project-1' });
        await reopenedPage.console.load();
        expect(reopenedPage.console.get()).toEqual({
            sql: 'select latest_draft', history: [{ sql: 'select after_clear' }],
        });

        await reopenedPage.console.clearHistory();
        rail.console.stageDraft('select late_draft');
        // Detach hands the last draft to the host before retiring the mount.
        const lastSave = rail.console.flushDraft();
        rail.dispose();
        await expect(lastSave).rejects.toMatchObject({ code: 'stale_surface' });

        const reopenedRail = open(session, { kind: 'session', sessionId: 'session-1' });
        await reopenedRail.console.load();
        expect(reopenedRail.console.get()).toEqual({ sql: 'select late_draft', history: [] });
    } finally {
        for (const mount of mounts) mount.dispose();
    }
});

it('opens the waiting approval of a plugin surface in the App, not as an external address', async () => {
    const executeAction = vi.fn(async () => ({ status: 'opened' }));
    const host = createPluginSurfaceHostApi({ surfaceContext: workbench,
        handlers: createPluginSurfaceLocalHostHandlers({ surfaceContext: workbench, executeAction }) });
    const open = (url: string) => host.handleRequest({ version: 1, requestId: url, surface: workbench, method: 'openExternalLink', payload: { url } });
    try {
        const href = buildApprovalHref('approval-1', 'home');
        await open(href);
        expect(router.push).toHaveBeenCalledWith(href);
        expect(executeAction).not.toHaveBeenCalled();
        await open('https://example.test/inbox/approvals/approval-1?serverId=home');
        expect(router.push).toHaveBeenCalledTimes(1);
        expect(executeAction).toHaveBeenCalledTimes(1);
    } finally {
        host.dispose?.();
    }
});
