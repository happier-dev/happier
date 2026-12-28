import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilesystemGetDirectoryTreeInputSchema, FilesystemListDirectoryInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { settingsParse } from '@/sync/domains/settings/settings';
import { publishSessionMessageChanges } from '@/sync/store/sessionMessageChanges';
import type { WorkspaceTreeNode } from '@/sync/ops/workspaceFileSystem/directoryBrowsing';
import { useFolderGalleryModel } from './useFolderGalleryModel';
import { useSessionMediaModel } from './useSessionMediaModel';
import { createGalleryStageItems } from './galleryStage';

await loadSyncSingletonForTests();
const account = createProviderSettingsAccountHarness();
const machineId = 'gallery-machine';
const listAction = 'daemon.filesystem.listDirectory';
const treeAction = 'daemon.filesystem.getDirectoryTree';
type ListingAction = typeof listAction | typeof treeAction;
type ListingInput = ReturnType<typeof FilesystemGetDirectoryTreeInputSchema.parse | typeof FilesystemListDirectoryInputSchema.parse>;

afterEach(async () => { await standardCleanup(); await account.reset(); });

async function installListings(reply: (action: ListingAction, input: ListingInput) => unknown, activation?: 'switch') {
    const home = await account.restore({ accountId: 'gallery-account', currentAccount: true,
        serverIdentityId: 'srv_gallery_home', activation });
    const scope = { serverId: home.serverId, machineId, rootPath: '/workspace' };
    const respond = vi.fn(reply);
    for (const actionId of [listAction, treeAction] as const) {
        await answerExternalActionAccountForHome(account.home, home.serverId, {
            machineId, actionId, tokenEpoch: 0,
            execute: input => respond(actionId, (actionId === listAction
                ? FilesystemListDirectoryInputSchema : FilesystemGetDirectoryTreeInputSchema).parse(input)),
            failure: result => {
                if (result && typeof result === 'object' && 'error' in result && 'errorCode' in result
                    && typeof result.error === 'string' && typeof result.errorCode === 'string') {
                    return { error: result.error, errorCode: result.errorCode };
                }
                return null;
            },
        });
    }
    return {
        scope,
        captureScope: { ...scope, rootPath: '/happier-home' },
        lifetime: { scope: { serverId: home.serverId, accountId: 'gallery-account' },
            isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        respond,
    };
}
const node = (name: string, modified: number, children?: readonly WorkspaceTreeNode[]): WorkspaceTreeNode => ({
    ...leaf(name, modified), type: 'directory' as const, children,
});
const listEntry = (name: string, modified: number) => ({ name, type: 'file' as const, modified, size: 100 });
const leaf = (name: string, modified: number) => ({ ...listEntry(name, modified), path: name });

describe('gallery models', () => {
    it('separates folders and other files, and widens a capped listing only on demand', async () => {
        const { scope, respond } = await installListings(action => action === listAction
            ? { success: true, entries: [{ name: 'fake.png', type: 'directory' }, listEntry('older.PNG', 1), listEntry('readme.md', 3)], truncated: true }
            : { success: true, tree: node('folder', 1, [leaf('older.PNG', 1), leaf('newer.mp4', 172800000)]) });
        let model!: ReturnType<typeof useFolderGalleryModel>;
        function Test() { model = useFolderGalleryModel({ scope, folderPath: 'folder', enabled: true }); return null; }
        await renderScreen(<Test />);
        await vi.waitFor(() => expect(model.incomplete).toBe(true));
        expect(model.folders.map(item => item.name)).toEqual(['fake.png']);
        expect(model.otherFiles.map(item => item.name)).toEqual(['readme.md']);
        expect(model.items.map(item => item.name)).toEqual(['older.PNG']);
        expect(respond.mock.calls.map(([action]) => action)).toEqual([listAction]);
        await act(async () => { await model.loadMore?.(); });
        expect(model.incomplete).toBe(false);
        expect(model.sections.map(section => section.items.map(item => item.name))).toEqual([['newer.mp4'], ['older.PNG']]);
        expect(createGalleryStageItems(model.items).map(item => [item.title, item.kind])).toEqual([
            ['newer.mp4', 'video'], ['older.PNG', 'image'],
        ]);
    });

    it('reopens the configured workspace attachment directory without transcript history', async () => {
        const { scope, lifetime, respond } = await installListings((_action, { path }) =>
            path === '/workspace/.uploads/messages/session'
                ? { success: true, tree: node('session', 0, [node('older-message', 0, [leaf('picture.png', 1)])]) }
                : { success: false, error: 'missing', errorCode: 'ENOENT' });
        await storage.getState().activateSettingsScope(lifetime.scope);
        storage.getState().applySettingsForScope(lifetime.scope, settingsParse({ attachmentsUploadsWorkspaceRelativeDir: '.uploads' }), 1);
        let model!: ReturnType<typeof useSessionMediaModel>;
        function Test() {
            model = useSessionMediaModel({ scope, captureScope: null, sessionId: 'session', enabled: true, online: true, lifetime });
            return null;
        }
        const screen = await renderScreen(<Test />);
        await vi.waitFor(() => expect(model.items.map(item => item.name)).toEqual(['picture.png']));
        await screen.unmount();
        respond.mockClear();
        const reopened = await renderScreen(<Test />);
        await vi.waitFor(() => expect(respond).toHaveBeenCalledWith(treeAction, expect.objectContaining({ path: '/workspace/.uploads/messages/session' })));
        expect(model.items.map(item => item.name)).toEqual(['picture.png']);
        await reopened.unmount();
    });

    it('reopens temporary media through the issued attachment handle', async () => {
        const { scope, respond } = await installListings(() => ({ success: false, error: 'missing', errorCode: 'ENOENT' }), 'switch');
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Gallery fixture requires its applied Account lifetime');
        await storage.getState().activateSettingsScope(lifetime.scope);
        storage.getState().applySettingsForScope(lifetime.scope, settingsParse({ attachmentsUploadsUploadLocation: 'os_temp' }), 1);
        const address = { serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId), sessionId: 'session' };
        storage.getState().applySessions([createSessionFixture({ id: address.sessionId, serverId: address.serverId })]);
        const handle = { v: 1 as const, id: 'issued-attachment', sessionId: 'session' };
        const path = '/daemon-temp/picture.png';
        storage.getState().applyMessages('session', [{
            role: 'user', id: 'upload-message', seq: 1, localId: 'upload-message', createdAt: 1, isSidechain: false,
            content: { type: 'text', text: 'Picture attached' }, meta: { happier: {
                kind: 'attachments.v1', payload: { attachments: [
                    { name: 'picture.png', path, sizeBytes: 12, attachmentHandle: handle },
                ] },
            } },
        }]);
        let model!: ReturnType<typeof useSessionMediaModel>;
        expect(readStoredSessionMessagesForAddress(storage.getState(), address))
            .toEqual([expect.objectContaining({ localId: 'upload-message' })]);
        function Test() {
            model = useSessionMediaModel({ scope, captureScope: null, sessionId: 'session', enabled: true, online: true, lifetime });
            return null;
        }
        const screen = await renderScreen(<Test />);
        await vi.waitFor(() => expect(model.items.map(item => item.name)).toEqual(['picture.png']));
        expect(createGalleryStageItems(model.items)[0]?.source.source).toMatchObject({
            kind: 'attachment', handle, lifetime: { scope: lifetime.scope },
        });
        expect(respond.mock.calls.some(([, input]) => input.path.startsWith('/daemon-temp'))).toBe(false);
        await screen.unmount();
    });

    it('merges recovered folders, retries only the failed folder, and discards results after refresh', async () => {
        const lastRead = createDeferred<{ success: true; entries: ReturnType<typeof listEntry>[] }>();
        let finalFolderReads = 0;
        const { scope, captureScope, lifetime, respond } = await installListings((action, input) => {
            const { path, rootPath } = input;
            if (action === listAction) {
                if (path.endsWith('/last')) {
                    finalFolderReads += 1;
                    return finalFolderReads === 1
                        ? { success: false, error: 'cannot read folder', errorCode: 'EACCES' }
                        : lastRead.promise;
                }
                return { success: true, entries: path.endsWith('/late') ? [listEntry('newest.webp', 5)]
                    : path.endsWith('/plugin-input-v1%3Afirst') ? [listEntry('retained.PNG', 1)] : [
                    { name: 'plugin-input-v1%3Afirst', type: 'directory', modified: 1 },
                    { name: 'late', type: 'directory', modified: 5 }, { name: 'last', type: 'directory', modified: 0 },
                ] };
            }
            expect(input).toHaveProperty('maxDepth', 2);
            if (rootPath === '/happier-home') return { success: true, tree: node('session', 0, [
                node('capture-id', 0, [leaf('capture.png', 4)]),
            ]) };
            if (path === '/workspace/.happier/uploads/messages/session') return { success: true, truncated: true, tree: node('session', 0, [
                node('plugin-input-v1%3Afirst', 0, Array.from({ length: 8 }, (_, index) => leaf(`input-${index}.png`, 1))),
                node('late', 0, Array.from({ length: 3 }, (_, index) => leaf(`follow-up-${index}.png`, 2))),
            ]) };
            if (path.includes('/generated/')) return { success: true, tree: node('session', 0, [
                node('output-id', 0, [leaf('output.mov', 3)]),
            ]) };
            return { success: false, error: 'missing', errorCode: 'ENOENT' };
        });
        let model!: ReturnType<typeof useSessionMediaModel>;
        function Test({ enabled }: { enabled: boolean }) {
            model = useSessionMediaModel({ scope, captureScope, sessionId: 'session', enabled, online: true, lifetime });
            return null;
        }
        const screen = await renderScreen(<Test enabled={false} />);
        expect(respond).not.toHaveBeenCalled();
        await act(async () => { screen.update(<Test enabled />); });
        await vi.waitFor(() => expect(model.items).toHaveLength(13));
        expect(model.items.filter(item => item.messageLocalId === 'plugin-input-v1:first')).toHaveLength(8);
        expect(model.items.filter(item => item.messageLocalId === 'late')).toHaveLength(3);
        expect(model.items.find(item => item.name === 'capture.png')).toMatchObject({ origin: 'captures' });
        expect(model.items.find(item => item.name === 'capture.png')?.messageLocalId).toBeUndefined();
        expect(model.items.find(item => item.name === 'output.mov')?.messageLocalId).toBe('output-id');
        expect(respond).toHaveBeenCalledTimes(4);
        expect(model.failures).toEqual([]);
        expect(model.incomplete).toBe(true);
        await act(async () => { await model.loadMore?.(); });
        expect(model.pendingFolders.map(folder => folder.name)).toEqual(['late', 'plugin-input-v1%3Afirst', 'last']);
        expect(respond).toHaveBeenCalledTimes(5);
        await act(async () => {
            const { pendingFolders, loadFolder } = model;
            for (const folder of pendingFolders) await loadFolder(folder.id);
        });
        expect(model.items[0]?.name).toBe('newest.webp');
        expect(model.items.map(item => item.name)).toContain('retained.PNG');
        expect(model.pendingFolders.map(folder => folder.name)).toEqual(['last']);
        expect(model.failures).toEqual([expect.objectContaining({ store: 'messages', errorCode: 'EACCES' })]);
        expect(model.incomplete).toBe(true);
        const lastFolder = model.pendingFolders[0]!;
        const inFlight = model.loadFolder(lastFolder.id);
        await vi.waitFor(() => expect(finalFolderReads).toBe(2));
        await act(async () => { model.refresh(); });
        await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(13));
        await act(async () => {
            lastRead.resolve({ success: true, entries: [listEntry('retired.png', 9)] });
            await inFlight;
        });
        expect(model.items.map(item => item.name)).not.toContain('retired.png');
        expect(model.pendingFolders).toEqual([]);
        expect(model.failures).toEqual([]);
        const ordinary = { kind: 'agent-text' as const, id: 'ordinary', localId: null, text: 'hello', createdAt: 1 };
        await act(async () => { publishSessionMessageChanges('session', [{ previous: null, next: ordinary }]); });
        expect(respond).toHaveBeenCalledTimes(13);
        const media = { ...ordinary, id: 'with-media', meta: { happier: {
            kind: 'session_media.v1', payload: { media: [{
                id: 'media', role: 'output', category: 'generated', mediaKind: 'image',
                mimeType: 'image/png', name: 'new.png', path: '.happier/uploads/generated/session/with-media/new.png',
                sizeBytes: 10, origin: { source: 'provider-generated' },
            }] },
        } } };
        await act(async () => { publishSessionMessageChanges('session', [{ previous: null, next: media }]); });
        await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(17));
    });
});
