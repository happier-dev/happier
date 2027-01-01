import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WORKSPACE_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';

import { act, applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture, createThemeFixture, renderScreen } from '@/dev/testkit';
import { createSessionFileNativeTransferBoundary } from '@/components/sessions/files/sessionFileNativeTransferTestkit';
import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit, type FileViewRpcRequest } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { transferMachine } from '@/components/sessions/files/sessionFileTransferTestkit';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true, renderCustomModals: true }).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const fs = await vi.hoisted(async () => {
    const { createRequire } = await import('node:module');
    const { dirname, join } = await import('node:path');
    const require = createRequire(join(process.cwd(), 'package.json'));
    return {
        ...(await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock('file:///markdown-preview'),
        nativeModulePath: join(dirname(require.resolve('expo-file-system/package.json')), 'src/ExpoFileSystem.ts'),
    };
});
vi.mock('expo-file-system', () => fs.module);
// Expo's native source wrapper can be imported by an already loaded module; its native classes
// still use the same filesystem boundary rather than reaching the unavailable device module.
vi.mock(fs.nativeModulePath, () => ({ default: {
    FileSystemDirectory: class extends fs.module.Directory { validatePath() {} },
    FileSystemFile: class extends fs.module.File { validatePath() {} },
    cacheDirectory: 'file:///markdown-preview',
} }));
// The native image decoder is the presentation boundary; Markdown, wells and byte transfer stay real.
vi.mock('expo-image', () => ({ Image: 'NativeImage' }));

const markdown = [
    '![Screen](./shot.png)',
    '![Second](./second.png)',
    '![Remote](https://remote.test/shot.png)',
    '[Sibling](CHAPTER.md) and [Nested](./examples/setup.md#L7)',
    '[Outside base](../../outside.md)',
    '[External](https://external.test/documentation)',
].join('\n\n');
await prepareSessionFilesViewTestkit();

async function waitForImage(screen: Awaited<ReturnType<typeof renderScreen>>, count = 1) {
    try {
        await vi.waitFor(() => expect(screen.findAllHostsByTestId('markdown-image-open')).toHaveLength(count));
    } catch (cause) {
        const { ImageWell } = await import('@/components/ui/media/ImageWell');
        const { MarkdownView } = await import('./MarkdownView');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const state = getStorage().getState();
        throw new Error(JSON.stringify({ markdown: screen.findAllByType(MarkdownView).map(node => ({
            images: Boolean(node.props.images), scope: node.props.imageScope,
        })), wells: screen.findAllByType(ImageWell).map(node => node.props.source),
        errors: screen.tree.root.findAll(node => Boolean(node.props.diagnosticCode)).map(node => node.props.diagnosticCode),
        profileScope: state.profileScope, projectRows: state.projectAccountRows }), { cause });
    }
}

describe('workspace Markdown entry points', () => {
    let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
    let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
    let fixtureId = 0;
    beforeEach(async () => {
        transfer = createSessionFileNativeTransferBoundary();
        const rpc = (request: FileViewRpcRequest) => request.method === 'daemon.filesystem.readFile'
                ? { success: true, content: Buffer.from(markdown).toString('base64') }
                : transfer.rpc(request);
        const serverUrl = `https://markdown-entry-${++fixtureId}.test`;
        const serverIdentityId = `srv_markdown_images_${fixtureId}`;
        const boundaries = await Promise.all((['daemon.filesystem.download', 'daemon.filesystem.readFile'] as const).map(actionId =>
            createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'alice', machineId: 'm1', actionId, tokenEpoch: 0,
                execute: (input, { target }) => {
                    if (target.kind !== 'machine') throw new Error('The Markdown fixture requires its admitted Machine target');
                    return rpc({ targetId: target.machineId, method: getActionSpec(actionId).bindings!.rpcMethod!, payload: input });
                },
            })));
        const machine = transferMachine({ id: 'm1', storageMode: 'plain', installationId: boundaries[0]!.machine.installationId,
            installationMlDsa65PublicKey: boundaries[0]!.machine.installationMlDsa65PublicKey, replacedByMachineId: null, access: boundaries[0]!.machine.access });
        const row = { ...boundaries[0]!.machine, operationProtocolCapabilities: machine.operationProtocolCapabilities,
            operationProtocolCapabilitiesRevision: machine.operationProtocolCapabilitiesRevision,
            daemonState: encodePlainMachineStoredContent(machine.daemonState) };
        fixture = await createSessionFilesViewFixture({ serverUrl, rootPath: '/repo', machine, serverIdentityId, machineCarrierOrigin: transfer.origin,
            credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'alice', provenance: { v: 1, kind: 'account', authority: 'present_user' }, tokenEpoch: 0 })).toString('base64url')}.signature` },
            rpc, request: async (url, init) => {
                const parsed = new URL(String(url));
                if (parsed.pathname === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [{
                    id: 'markdown-checkout', serverId: serverIdentityId, machineId: 'm1', rootPath: '/repo', createdAtMs: 1,
                }] }));
                if (parsed.pathname === '/v1/machines') return Response.json([row]);
                if (parsed.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === row.id ? row : null);
                if (parsed.pathname === '/v1/machines/m1') return Response.json({ machine: row });
                if (parsed.pathname.startsWith('/v1/actions/')) {
                    for (const boundary of boundaries) {
                        const response = await boundary.handle(parsed, init);
                        if (response) return response;
                    }
                }
                return transfer.request(url, init);
            } });
        fixture.storage.getState().applyLocalSettings({ remoteImageConsentV1: [] }, { source: 'ui' });
        await vi.waitFor(() => expect(fixture.storage.getState().projectAccountRows).toEqual(expect.objectContaining({
            scope: { serverId: serverIdentityId, accountId: 'alice' }, status: 'ready',
        })));
        applyProjectAccountRowsFixture(fixture.storage, { workspaceRefs: [{ id: 'markdown-checkout', ...fixture.scope, createdAtMs: 1 }] });
    });
    afterEach(async () => { await fixture.dispose(); });

    it.each(['file', 'readme'] as const)('%s renders relative images, opens its gallery, and grants remote consent only on Load', async entry => {
        const { FileContentPanel } = await import('@/components/workspaces/files/file/FileContentPanel');
        const { CodeReadmeCard } = await import('@/components/projects/files/code/CodeReadmeCard');
        const { Modal, ModalProvider } = await import('@/modal');
        const content = entry === 'file'
            ? <FileContentPanel workspaceScope={fixture.scope} theme={createThemeFixture()} displayMode="markdown" sessionId={fixture.session.id}
                filePath="docs/README.md" fileContent={markdown} diffContent={null} language="markdown"
                selectedLineKeys={new Set()} lineSelectionEnabled={false} onToggleLine={() => {}} />
            : <CodeReadmeCard scope={fixture.scope} path="docs/README.md" />;
        const screen = await renderScreen(<ModalProvider>{content}</ModalProvider>);
        await waitForImage(screen, 2);
        expect(transfer.prepares.map(request => request.payload)).toEqual(expect.arrayContaining([
            expect.objectContaining({ rootPath: '/repo', path: '/repo/docs/shot.png' }),
            expect.objectContaining({ rootPath: '/repo', path: '/repo/docs/second.png' }),
        ]));
        expect(screen.findAllByTestId('markdown-remote-images').length).toBeGreaterThan(0);
        expect(fixture.storage.getState().localSettings.remoteImageConsentV1).toEqual([]);
        expect(screen.findAllByType('NativeImage').some(image => image.props.source.uri === 'https://remote.test/shot.png')).toBe(false);
        await act(async () => { screen.findAllByTestId('markdown-image-open')[0]!.props.onPress(); });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ kind: 'stage' }),
            props: expect.objectContaining({ items: [
                expect.objectContaining({ source: expect.objectContaining({ source: { kind: 'workspace', scope: fixture.scope, filePath: 'docs/shot.png' } }) }),
                expect.objectContaining({ source: expect.objectContaining({ source: { kind: 'workspace', scope: fixture.scope, filePath: 'docs/second.png' } }) }),
            ] }),
        }));
        // The canonical modal boundary mounts the real stage and its neighbours. Both reuse the
        // already rendered inline pictures, rather than acquiring each workspace image again.
        await vi.waitFor(() => expect(screen.findByTestId('media-stage-image')).toBeTruthy());
        expect(transfer.prepares).toHaveLength(2);
        await act(async () => Modal.hideAll());
        await act(async () => { screen.findAllByTestId('markdown-load-remote-images')[0]!.props.onPress(); });
        await vi.waitFor(() => expect(screen.findAllByTestId('markdown-remote-images')).toHaveLength(0));
        expect(screen.findAllByType('NativeImage').some(image => image.props.source.uri === 'https://remote.test/shot.png')).toBe(true);
        expect(fixture.storage.getState().localSettings.remoteImageConsentV1).toEqual([]);
        expect(transfer.prepares).toHaveLength(2);
        await screen.unmount();
    });

    it('reloads a README image replaced at the same path and opens the updated bytes in the gallery', async () => {
        const { CodeReadmeCard } = await import('@/components/projects/files/code/CodeReadmeCard');
        const { ModalProvider } = await import('@/modal');
        const view = (revision: number) => <ModalProvider>
            <CodeReadmeCard scope={fixture.scope} path="docs/README.md" reloadToken={revision} />
        </ModalProvider>;
        const screen = await renderScreen(view(1));
        try {
            await waitForImage(screen, 2);
            const bytes = () => screen.findAllByType('NativeImage').map(node => fs.files.get(node.props.source.uri));
            expect(bytes()).toContainEqual([97, 98, 99]);

            transfer.setPayload(new Uint8Array([100, 101, 102]));
            await screen.update(view(2));
            await vi.waitFor(() => expect(bytes()).toEqual([[100, 101, 102], [100, 101, 102]]));
            await act(async () => screen.findAllByTestId('markdown-image-open')[0]!.props.onPress());
            await vi.waitFor(() => expect(screen.findByTestId('media-stage-image')).toBeTruthy());
            expect(bytes().every(image => image?.join() === '100,101,102')).toBe(true);
            expect(transfer.prepares).toHaveLength(4);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['file', 'readme'] as const)('%s opens relative links in its own workspace at the referenced line', async entry => {
        const { FileContentPanel } = await import('@/components/workspaces/files/file/FileContentPanel');
        const { CodeReadmeCard } = await import('@/components/projects/files/code/CodeReadmeCard');
        const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
        const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
        const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
        const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
        const { Linking } = await import('react-native');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const state = createWorkspaceState({ id: 'markdown-tab', target: { kind: 'session', params: {
            id: fixture.session.id, serverId: fixture.scope.serverId,
        } }, pinned: true, preview: false });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const navigation = createWorkspaceNavigationAdapter({ getState: () => state, getCatalog: () => catalog,
            dispatch() {}, createId: () => 'file-tab', onChange() {}, transport: { commit() {} } });
        const execute = createWorkspaceActionAdapter({ getState: () => state, navigation, readCanvas: () => null, createId: () => 'file-tab' });
        const opened: unknown[] = [];
        const unregister = registerMountedWorkspaceAction(async request => {
            const result = await execute(request.actionId, request.input, request.context);
            const parsed = WORKSPACE_ACTION_INPUT_SCHEMAS['workspace.tabs.open'].safeParse(request.input);
            if (result.ok && parsed.success && parsed.data.file) opened.push(parsed.data.file);
            return result;
        });
        const fileLinkTarget = entry === 'file'
            ? { kind: 'session' as const, sessionId: fixture.session.id, serverId: fixture.scope.serverId }
            : { kind: 'project' as const, workspaceRefId: 'markdown-checkout', ...fixture.scope };
        const targetProps = { fileLinkTarget };
        const content = entry === 'file'
            ? <FileContentPanel workspaceScope={fixture.scope} theme={createThemeFixture()} displayMode="markdown" sessionId={fixture.session.id}
                filePath="docs/README.md" fileContent={markdown} diffContent={null} language="markdown"
                selectedLineKeys={new Set()} lineSelectionEnabled={false} onToggleLine={() => {}} {...targetProps} />
            : <CodeReadmeCard scope={fixture.scope} path="docs/README.md" {...targetProps} />;
        const screen = await fixture.render(<WorkspaceNavigationProvider value={{
            active: true, state, canGoBack: false, canGoForward: false, openHref: () => false, activateTab() {}, closeTab() {},
            closeTabs() {}, dispatch() {}, navigationForTab: () => ({ push() {}, replace() {}, back() {} }),
            registerBackStep: () => () => {}, back() {}, forward() {},
        }}>{content}</WorkspaceNavigationProvider>);
        const external = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        try {
            const findProse = (label: string) => screen.findAllByType('EnrichedMarkdownText').find(
                node => typeof node.props.markdown === 'string' && node.props.markdown.includes(label),
            );
            await vi.waitFor(() => expect(findProse('Sibling')).toBeTruthy());
            const prose = findProse('Sibling')!;
            expect.soft(prose.props.markdown).toContain('[Sibling](CHAPTER.md)');
            expect.soft(prose.props.markdown).toContain('[Nested](./examples/setup.md#L7)');
            await act(async () => prose.props.onLinkPress({ url: 'CHAPTER.md' }));
            await act(async () => prose.props.onLinkPress({ url: './examples/setup.md#L7' }));
            const outside = findProse('Outside base')!;
            await act(async () => outside.props.onLinkPress({ url: '../../outside.md' }));
            const externalProse = findProse('External')!;
            await act(async () => externalProse.props.onLinkPress({ url: 'https://external.test/documentation' }));
            await vi.waitFor(() => expect(external.mock.calls).toEqual([['https://external.test/documentation']]));
            await vi.waitFor(() => expect(opened).toEqual([
                expect.objectContaining({ target: fileLinkTarget, path: 'docs/CHAPTER.md' }),
                expect.objectContaining({ target: fileLinkTarget, path: 'docs/examples/setup.md',
                    anchor: { kind: 'fileLine', startLine: 7 } }),
            ]));
        } finally {
            external.mockRestore();
            unregister();
            await screen.unmount();
        }
    });

    it('opens the same workspace file reference in an expanded table', async () => {
        const { MarkdownView } = await import('./MarkdownView');
        const { ModalProvider } = await import('@/modal');
        const onLinkPress = vi.fn(() => true);
        const path = 'CHAPTER.md';
        const markdown = ['| Guide |', '| --- |', '| [Setup](' + path + ') |'].join('\n');
        const screen = await renderScreen(<ModalProvider>
            <MarkdownView markdown={markdown} workspaceFileLinks onLinkPress={onLinkPress} />
        </ModalProvider>);
        const readLink = () => screen.findAllByType('Text').filter(node =>
            node.props.accessibilityRole === 'link' && node.props.children === 'Setup',
        );
        try {
            await act(async () => readLink()[0]!.props.onPress());
            expect(onLinkPress).toHaveBeenLastCalledWith(path);
            onLinkPress.mockClear();

            await act(async () => screen.findByTestId('markdown-table-open')!.props.onPress());
            await vi.waitFor(() => expect(screen.findByTestId('markdown-table-viewer-scroll-y')).toBeTruthy());
            expect(readLink()).toHaveLength(2);
            await act(async () => readLink()[1]!.props.onPress());
            expect(onLinkPress).toHaveBeenLastCalledWith(path);
        } finally {
            await screen.unmount();
        }
    });

    it.each(['session', 'project'] as const)('public plugin Markdown resolves workspace images through its admitted %s target', async kind => {
        const { Markdown } = await import('@happier-dev/plugin-ui/components');
        const { PluginUiPresentationHostProviderInternal } = await import('../../../../../packages/plugin-ui/src/presentationHost/context');
        const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
        const host = createPluginUiPrivatePresentationHost(undefined, { markdownWorkspace: {
            target: kind === 'session' ? { kind, sessionId: fixture.session.id } : { kind, projectKey: 'markdown-checkout', checkout: {
                id: 'markdown-checkout', serverId: fixture.scope.serverId, machineId: fixture.scope.machineId, rootPath: fixture.scope.rootPath, createdAtMs: 1,
            } },
            serverId: fixture.scope.serverId,
        } });
        const screen = await renderScreen(<PluginUiPresentationHostProviderInternal host={host}>
            <Markdown value="![Plugin](./shot.png)" images={{ resolve: () => ({ kind: 'workspace', path: 'docs/shot.png' }), remoteLoaded: false, onLoadRemote() {} }} />
        </PluginUiPresentationHostProviderInternal>);
        await waitForImage(screen);
        expect(transfer.prepares.map(request => request.payload)).toEqual(expect.arrayContaining([
            expect.objectContaining({ rootPath: '/repo', path: '/repo/docs/shot.png' }),
        ]));
        expect(screen.findAllByType('NativeImage').some(image => image.props.source.uri.startsWith('file:///markdown-preview/'))).toBe(true);
        const image = screen.findAllByType('NativeImage').find(node => node.props.source.uri.startsWith('file:///markdown-preview/'))!;
        expect(fs.files.get(image.props.source.uri)).toEqual([97, 98, 99]);
        await act(async () => { screen.findAllByTestId('markdown-image-open')[0]!.props.onPress(); });
        const { Modal } = await import('@/modal');
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({ chrome: expect.objectContaining({ kind: 'stage' }),
            props: expect.objectContaining({ items: [expect.objectContaining({ source: expect.objectContaining({
                source: expect.objectContaining({ kind: 'workspace', scope: expect.objectContaining(fixture.scope), filePath: 'docs/shot.png' }),
            }) })] }) }));
        await screen.unmount();
    });

    it('does not infer workspace authority for a plugin without an admitted workspace target', async () => {
        const { Markdown } = await import('@happier-dev/plugin-ui/components');
        const { PluginUiPresentationHostProviderInternal } = await import('../../../../../packages/plugin-ui/src/presentationHost/context');
        const { createPluginUiPrivatePresentationHost } = await import('@/components/plugins/surfaces/pluginUiPrivatePresentationHost');
        const screen = await renderScreen(<PluginUiPresentationHostProviderInternal host={createPluginUiPrivatePresentationHost(undefined)}>
            <Markdown value="![Plugin](./shot.png)" images={{ resolve: () => ({ kind: 'workspace', path: 'docs/shot.png' }), remoteLoaded: false, onLoadRemote() {} }} />
        </PluginUiPresentationHostProviderInternal>);
        expect(screen.findAllByTestId('markdown-image-open')).toHaveLength(0);
        expect(transfer.prepares).toHaveLength(0);
        await screen.unmount();
    });
});
