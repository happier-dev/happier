import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { Platform, StyleSheet } from 'react-native';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createSessionFileNativeTransferBoundary } from '@/components/sessions/files/sessionFileNativeTransferTestkit';
import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { transferMachine } from '@/components/sessions/files/sessionFileTransferTestkit';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { SessionMediaInlineImages } from './SessionMediaInlineImages';
import { SessionMessageMedia } from './SessionMessageMedia';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { TranscriptListShell } from '@/components/sessions/transcript/viewport/shell/TranscriptListShell';
import { resolveMainTranscriptListShellFrame } from '@/components/sessions/transcript/viewport/shell/transcriptListShellCapabilities';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { parseSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

const legendBoundary = vi.hoisted(() => ({ rowHost: {}, scrollToIndex: vi.fn() }));
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const React = await import('react');
    return {
        ...await importOriginal<typeof import('@legendapp/list/react-native')>(),
        LegendList: React.forwardRef((props: {
            data: readonly { id: string }[];
            renderItem: (info: { item: { id: string }; index: number }) => React.ReactNode;
        }, ref) => {
            React.useImperativeHandle(ref, () => ({
                cancelScroll: vi.fn(),
                getState: () => ({ elementAtIndex: (index: number) => index === 0 ? legendBoundary.rowHost : null }),
                scrollToIndex: legendBoundary.scrollToIndex,
            }), []);
            return <>{props.data.map((item, index) => <React.Fragment key={item.id}>{props.renderItem({ item, index })}</React.Fragment>)}</>;
        }),
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
const fileSystem = vi.hoisted(() => ({ files: new Map<string, number[]>() }));
vi.mock('expo-file-system', async () => {
    const boundary = (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock();
    fileSystem.files = boundary.files;
    return boundary.module;
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('expo-image', () => ({
    Image: 'ExpoImage',
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});

let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let rejectDownloads = false;
beforeAll(prepareSessionFilesViewTestkit);
beforeEach(async () => {
    rejectDownloads = false;
    fileSystem.files.clear();
    const serverIdentityId = 'srv_session_media_images';
    transfer = createSessionFileNativeTransferBoundary({ owner: { homeId: serverIdentityId, accountId: 'alice' } });
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://session-file-views.test', serverIdentityId,
        accountId: 'alice', machineId: 'm1', actionId: 'daemon.filesystem.download', tokenEpoch: 0,
        execute: (input, { target }) => {
            if (target.kind !== 'machine') throw new Error('Expected a preview Machine');
            return rejectDownloads ? { success: false, error: 'not_found' }
                : transfer.rpc({ targetId: target.machineId,
                    method: getActionSpec('daemon.filesystem.download').bindings!.rpcMethod!, payload: input });
        },
    });
    const machine = transferMachine({ id: 'm1', storageMode: 'plain', installationId: boundary.machine.installationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey, replacedByMachineId: null, access: boundary.machine.access });
    const row = { ...boundary.machine, operationProtocolCapabilities: machine.operationProtocolCapabilities,
        operationProtocolCapabilitiesRevision: machine.operationProtocolCapabilitiesRevision,
        daemonState: encodePlainMachineStoredContent(machine.daemonState) };
    fixture = await createSessionFilesViewFixture({ sessionId: 's1', rootPath: '/repo', machine, serverIdentityId,
        credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'alice', provenance: { v: 1, kind: 'account', authority: 'present_user' }, tokenEpoch: 0 })).toString('base64url')}.signature` },
        machineCarrierOrigin: transfer.origin, rpc: transfer.rpc, request: async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/machines') return Response.json([row]);
            if (parsed.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                id => id === row.id ? row : null);
            if (parsed.pathname === '/v1/machines/m1') return Response.json({ machine: row });
            if (parsed.pathname.startsWith('/v1/actions/')) {
                const response = await boundary.handle(parsed, init);
                if (response) return response;
            }
            return transfer.request(url, init);
        } });
    fixture.storage.getState().applySettingsLocal({ filesImagePreviewCacheMaxEntries: 0, filesImagePreviewMaxBytes: 1_000_000 });
});

afterEach(async () => {
    standardCleanup();
    await fixture.dispose();
});

describe('SessionMediaInlineImages', () => {
    it('previews and opens path media from the mounted Home while another Home is active', async () => {
        const mountedMachines = fixture.storage.getState().machineListByServerId[fixture.scope.serverId];
        const active = await createSessionFilesViewFixture({
            serverUrl: 'https://other-session-file-views.test', serverIdentityId: 'srv_other_session_media',
            sessionId: 'other-session', machineId: 'other-machine', machine: null, machineCarrierOrigin: transfer.origin,
            request: async (url, init) => new URL(String(url)).origin === transfer.origin
                ? transfer.request(url, init) : new Response(null, { status: 404 }),
        });
        try {
            // The test Home bootstrap replaces the visible Session map. Retain the mounted Home's hydrated records.
            fixture.storage.setState(state => ({
                isDataReady: true,
                sessions: { ...state.sessions, [fixture.session.id]: fixture.session },
                machineListByServerId: { ...state.machineListByServerId, [fixture.scope.serverId]: mountedMachines },
            }));
            expect(getActiveServerSnapshot().serverId).toBe(active.scope.serverId);
            expect(fixture.storage.getState().machineListByServerId[active.scope.serverId] ?? []).toEqual([]);
            const image = '.happier/uploads/artifacts/picture.png';
            const video = '.happier/uploads/artifacts/recording.webm';
            const sessionMedia = parseSessionMediaMessageMeta({ kind: 'session_media.v1', payload: { media: [
                { id: 'picture', role: 'output', category: 'tool-artifact', mediaKind: 'image', mimeType: 'image/png',
                    name: 'picture.png', path: image, sizeBytes: 3, origin: { source: 'tool-output' } },
                { id: 'recording', role: 'output', category: 'tool-artifact', mediaKind: 'video', mimeType: 'video/webm',
                    name: 'recording.webm', path: video, sizeBytes: 3, origin: { source: 'tool-output' } },
            ] } });
            const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
            const { resolveCompactAppDestinations, hrefForDestinationRef, resolveDestinationRefFromHref } =
                await import('@/components/appShell/destinations/compactAppDestinationCatalog');
            const { useTranscriptFileLinks } = await import('@/components/sessions/transcript/useTranscriptFileLinks');
            const source = createTestSessionTranscriptSource({ sessionId: fixture.session.id, serverId: fixture.scope.serverId,
                workspacePath: fixture.scope.rootPath, navigate: () => {},
                interaction: { canOpenFiles: true, canSendMessages: false, canApprovePermissions: false } });
            const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
            let navigation: import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue | undefined;
            function MountedMedia() {
                const links = useTranscriptFileLinks({ sessionId: fixture.session.id, workspacePath: fixture.scope.rootPath, canOpenFiles: true });
                return <SessionMessageMedia sessionId={fixture.session.id} serverId={links.sessionAddress?.serverId}
                    sessionMedia={sessionMedia} attachments={null} onOpenPath={links.openPath} canOpenFiles canPreviewMedia />;
            }
            const screen = await fixture.render(<WorkspaceProvider enabled catalog={catalog}>{owner => {
                navigation = owner;
                return wrapWithSessionTranscriptSource(<MountedMedia />, source);
            }}</WorkspaceProvider>);
            await vi.waitFor(() => {
                const picture = screen.findByTestId(`message-session-media-inline-image-preview:${image}`);
                expect(picture?.type).toBe('ExpoImage');
                expect(fileSystem.files.get(picture?.props.source.uri)).toEqual([97, 98, 99]);
                expect(screen.root.findAllByType('VideoView')).toHaveLength(1);
            });
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.show).mockClear();
            screen.pressByTestId(`message-session-media-inline-image:${image}`);
            const items = vi.mocked(Modal.show).mock.lastCall?.[0]?.props?.items;
            expect(items).toHaveLength(2);
            const { SessionStoredImageThumbnail } = await import('./SessionStoredImageThumbnail');
            const toolPicture = await fixture.render(<SessionStoredImageThumbnail sessionId={fixture.session.id}
                serverId={fixture.scope.serverId} machineId={null} storage="session"
                media={sessionMedia!.inlineImages} mediaPreviewEnabled testID="tool-picture" />);
            await vi.waitFor(() => expect(toolPicture.findByTestId(`tool-picture-inline-image-preview:${image}`)?.type).toBe('ExpoImage'));
            toolPicture.pressByTestId(`tool-picture-inline-image:${image}`);
            expect(vi.mocked(Modal.show).mock.lastCall?.[0]?.props?.items?.[0]?.targetSession)
                .toEqual({ sessionId: fixture.session.id, serverId: fixture.scope.serverId });
            await toolPicture.unmount();
            for (const [index, path] of [image, video].entries()) {
                expect(items[index].targetSession).toEqual({ sessionId: fixture.session.id, serverId: fixture.scope.serverId });
                expect(items[index].source.source).toMatchObject({ kind: 'session', serverId: fixture.scope.serverId, filePath: path });
                await act(async () => items[index].openFile());
                await vi.waitFor(() => {
                    const opened = Object.values(navigation?.state.tabs ?? {}).flatMap(tab => {
                        const href = hrefForDestinationRef(catalog, tab.target);
                        const target = href ? resolveDestinationRefFromHref(catalog, href) : null;
                        if (!target) return [];
                        const query = new URLSearchParams(target.params);
                        return query.has('fileView') ? [[query.get('serverId'), query.get('path')]] : [];
                    });
                    expect(opened).toContainEqual([fixture.scope.serverId, path]);
                });
            }
            expect(getActiveServerSnapshot().serverId).toBe(active.scope.serverId);
            await screen.unmount();
        } finally {
            await active.dispose();
        }
    });

    it.each([
        ['video', 'policy_revoked'], ['video', 'session_closed'], ['video', 'user_stopped'], ['video', undefined], ['image', 'policy_revoked'],
    ] as const)(
        'presents the persisted %s recording reason %s in its list and player', async (mediaKind, outcomeReason) => {
            const name = !outcomeReason ? 'private-policy_revoked.webm'
                : mediaKind === 'video' ? 'recording.webm' : 'recording.png';
            const path = `.happier/uploads/artifacts/session-1/message-1/${name}`;
            const parsed = parseSessionMediaMessageMeta({ kind: 'session_media.v1', payload: { media: [{
                id: 'recording-privacy', role: 'output', category: 'tool-artifact', mediaKind,
                mimeType: mediaKind === 'video' ? 'video/webm' : 'image/png', name, path, sizeBytes: 2048,
                origin: { source: 'tool-output' },
                ...(outcomeReason ? { browserRecording: { outcomeReason } } : {}),
            }] } });
            const { t } = await import('@/text');
            const labels = [t('browserRecording.status.stoppedForPrivacy'), t('browserRecording.status.endedWithSource')];
            const shown = outcomeReason === 'policy_revoked' ? [labels[0]] : outcomeReason === 'session_closed' ? [labels[1]] : [];
            const screen = await renderScreen(<SessionMediaInlineImages sessionId="s1" media={parsed!.inlineMedia}
                onOpenPath={() => {}} fileOpenEnabled mediaPreviewEnabled />);
            expect(labels.filter(label => screen.getTextContent().includes(label))).toEqual(shown);
            const tile = screen.findByTestId(`message-session-media-inline-${mediaKind}:${path}`)!;
            expect(labels.filter(label => tile.props.accessibilityLabel.includes(label))).toEqual(shown);
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.show).mockClear();
            screen.pressByTestId(`message-session-media-inline-${mediaKind}:${path}`);
            const [config] = vi.mocked(Modal.show).mock.calls[0]!;
            await screen.unmount();
            setReducedMotionPreferenceOverride(true);
            try {
                const Stage = config!.component;
                const player = await renderScreen(<InjectedAuthProvider credentials={null}>
                    <Stage {...config!.props} onClose={() => {}} />
                </InjectedAuthProvider>);
                // The stage's code loads when it first opens.
                await vi.waitFor(() => expect(player.findByTestId('media-stage-close')).not.toBeNull());
                expect(labels.filter(label => player.getTextContent().includes(label))).toEqual(shown);
                await player.unmount();
            } finally { setReducedMotionPreferenceOverride(null); }
        },
    );

    it('keeps the privacy annotation visible when media previews are disabled', async () => {
        const { t } = await import('@/text');
        const screen = await renderScreen(<SessionMediaInlineImages sessionId="s1" media={[{
            id: 'private-stop', mediaKind: 'video', name: 'recording.webm', path: '.happier/uploads/artifacts/s/m/recording.webm',
            mimeType: 'video/webm', sizeBytes: 2048, role: 'output', category: 'tool-artifact',
            browserRecording: { outcomeReason: 'policy_revoked' },
        }]} onOpenPath={() => {}} fileOpenEnabled={false} mediaPreviewEnabled={false} />);
        expect(screen.getTextContent()).toContain(t('browserRecording.status.stoppedForPrivacy'));
        expect(transfer.prepares).toEqual([]);
    });

    it('reveals a ringed native thumbnail through its measured transcript row', async () => {
        const path = '.happier/uploads/attachments/focus.png';
        const onRevealNativeItem = vi.fn();
        const measureLayout = vi.fn((relativeTo: unknown, onSuccess: (x: number, y: number, width: number, height: number) => void) => {
            expect(relativeTo).toBe(legendBoundary.rowHost);
            onSuccess(0, 28, 160, 90);
        });
        await renderScreen(
            <TranscriptListShell
                data={[{ id: 'other-message' }, { id: 'message-1' }]}
                dataKey="image-focus"
                keyExtractor={item => item.id}
                frame={resolveMainTranscriptListShellFrame({ legendInitialScrollAtEnd: false, platformOS: 'ios' })}
                webDomObservation={createWebDomScrollObservation()}
                onRevealNativeItem={onRevealNativeItem}
                renderItem={({ item }) => item.id === 'message-1' ? <SessionMediaInlineImages
                    sessionId="s1"
                    media={[{ id: 'focus-image', status: 'available', name: 'focus.png', path,
                        mimeType: 'image/png', sizeBytes: 42, category: 'attachment', role: 'input' }]}
                    onOpenPath={() => { throw new Error('Image focus must not open the file'); }}
                    fileOpenEnabled
                    mediaPreviewEnabled
                    ringedPath={path}
                /> : null}
            />,
            { createNodeMock: element => element.props.collapsable === false ? { measureLayout } : null },
        );
        expect(onRevealNativeItem).toHaveBeenCalledWith({ index: 1, itemOffsetPx: -28 });
    });

    it('ignores a native focus measurement after its image focus was cleared', async () => {
        const path = '.happier/uploads/attachments/focus-cancelled.png';
        const onRevealNativeItem = vi.fn();
        const measurement: { complete?: (x: number, y: number, width: number, height: number) => void } = {};
        const render = (ringedPath: string | null) => <TranscriptListShell
            data={[{ id: 'message-1' }]}
            dataKey="cancelled-image-focus"
            keyExtractor={item => item.id}
            frame={resolveMainTranscriptListShellFrame({ legendInitialScrollAtEnd: false, platformOS: 'ios' })}
            webDomObservation={createWebDomScrollObservation()}
            onRevealNativeItem={onRevealNativeItem}
            renderItem={() => <SessionMediaInlineImages
                sessionId="s1"
                media={[{ id: 'focus-cancelled', status: 'available', name: 'focus-cancelled.png', path,
                    mimeType: 'image/png', sizeBytes: 42, category: 'attachment', role: 'input' }]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
                ringedPath={ringedPath}
            />}
        />;
        const screen = await renderScreen(render(path), {
            createNodeMock: element => element.props.collapsable === false ? {
                measureLayout: (_relativeTo: unknown, onSuccess: NonNullable<typeof measurement.complete>) => { measurement.complete = onSuccess; },
            } : null,
        });
        expect(measurement.complete).toBeDefined();
        await act(async () => { screen.update(render(null)); });
        measurement.complete?.(0, 28, 160, 90);
        expect(onRevealNativeItem).not.toHaveBeenCalled();
    });

    it('reveals native images in bounded transcript shells through the renderer scroll owner', async () => {
        const path = '.happier/uploads/attachments/bounded-focus.png';
        legendBoundary.scrollToIndex.mockClear();
        await renderScreen(
            <TranscriptListShell
                data={[{ id: 'bounded-message' }]}
                dataKey="bounded-image-focus"
                keyExtractor={item => item.id}
                frame={resolveMainTranscriptListShellFrame({ legendInitialScrollAtEnd: false, platformOS: 'ios' })}
                webDomObservation={createWebDomScrollObservation()}
                renderItem={() => <SessionMediaInlineImages
                    sessionId="s1"
                    media={[{ id: 'bounded-focus', status: 'available', name: 'bounded-focus.png', path,
                        mimeType: 'image/png', sizeBytes: 42, category: 'attachment', role: 'input' }]}
                    onOpenPath={() => {}}
                    fileOpenEnabled
                    mediaPreviewEnabled
                    ringedPath={path}
                />}
            />,
            { createNodeMock: element => element.props.collapsable === false ? {
                measureLayout: (_relativeTo: unknown, onSuccess: (x: number, y: number, width: number, height: number) => void) => onSuccess(0, 40, 160, 90),
            } : null },
        );
        expect(legendBoundary.scrollToIndex).toHaveBeenCalledWith({ index: 0, viewOffset: -40, animated: false });
    });

    it('keeps browser thumbnail reveal on the existing nearest scroll path', async () => {
        const path = '.happier/uploads/attachments/focus-web.png';
        const scrollIntoView = vi.fn();
        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        try {
            await renderScreen(
                <SessionMediaInlineImages
                    sessionId="s1"
                    media={[{ id: 'focus-web', status: 'available', name: 'focus-web.png', path,
                        mimeType: 'image/png', sizeBytes: 42, category: 'attachment', role: 'input' }]}
                    onOpenPath={() => {}}
                    fileOpenEnabled
                    mediaPreviewEnabled
                    ringedPath={path}
                />,
                { createNodeMock: element => element.props.collapsable === false ? { scrollIntoView } : null },
            );
            expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
    });

    it('renders public media as inert metadata without invoking a preview resolver', async () => {
        const path = '.happier/uploads/generated/public.png';
        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="public"
                media={[{
                    id: 'public-image',
                    status: 'available',
                    name: 'public.png',
                    path,
                    mimeType: 'image/png',
                    sizeBytes: 42,
                    category: 'generated',
                    role: 'output',
                }]}
                onOpenPath={() => {
                    throw new Error('public media must not open a file');
                }}
                fileOpenEnabled={false}
                mediaPreviewEnabled={false}
            />,
        );

        const tile = screen.findByTestId(`message-session-media-inline-image:${path}`);
        expect(tile?.type).toBe('View');
        expect(tile?.props.onPress).toBeUndefined();
        expect(transfer.prepares).toEqual([]);
    });

    it('renders available video references as accessible file-opening media tiles', async () => {
        const { t } = await import('@/text');
        const onOpenPath = vi.fn();

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'recording-1',
                    mediaKind: 'video',
                    status: 'available',
                    name: 'browser-recording.webm',
                    path: '.happier/uploads/artifacts/session-1/message-1/browser-recording.webm',
                    mimeType: 'video/webm',
                    sizeBytes: 2048,
                    category: 'tool-artifact',
                    role: 'output',
                } as any]}
                onOpenPath={onOpenPath}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tile = screen.findByTestId('message-session-media-inline-video:.happier/uploads/artifacts/session-1/message-1/browser-recording.webm');

        expect(tile?.props.accessibilityRole).toBe('button');
        expect(tile?.props.accessibilityLabel).toBe(t('files.sessionMedia.toolArtifactVideoA11y', { name: 'browser-recording.webm' }));

        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        screen.pressByTestId('message-session-media-inline-video:.happier/uploads/artifacts/session-1/message-1/browser-recording.webm');
        // The video opens in the Media stage; its "Open file" reaches the File page.
        expect(Modal.show).toHaveBeenCalledTimes(1);
        const [config] = vi.mocked(Modal.show).mock.calls[0] ?? [];
        expect(config?.props?.items).toHaveLength(1);
        expect(config?.props?.items[0]).toMatchObject({ kind: 'video', title: 'browser-recording.webm' });
        expect(onOpenPath).not.toHaveBeenCalled();
        config?.props?.items[0].openFile();
        expect(onOpenPath).toHaveBeenCalledWith('.happier/uploads/artifacts/session-1/message-1/browser-recording.webm');
    });

    it('keeps the neutral recording label and the original filename when the preview cannot load', async () => {
        rejectDownloads = true;
        const { t } = await import('@/text');
        const path = '.happier/uploads/artifacts/session-1/message-1/0ea07d-browser-recording-browser_recording_87a6e3e2.mp4';
        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'recording-2', mediaKind: 'video', status: 'available',
                    name: 'browser-recording-browser_recording_87a6e3e2.mp4', path,
                    mimeType: 'video/mp4', sizeBytes: 2048, category: 'tool-artifact', role: 'output',
                    browserRecording: { outcomeReason: 'user_stopped' },
                }]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tileId = `message-session-media-inline-video:${path}`;
        await vi.waitFor(() => expect(screen.findByTestId(tileId)?.props.accessibilityHint)
            .toBe(t('files.sessionMedia.previewUnavailableA11y')));
        const text = screen.getTextContent();
        expect(text).toContain(t('files.sessionMedia.noPreview'));
        expect(text).not.toContain('browser_recording_87a6e3e2');
        expect(screen.findByTestId(tileId)?.props.accessibilityLabel)
            .toBe(t('files.sessionMedia.toolArtifactVideoA11y', { name: t('screenCapture.recording.title') }));

        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        screen.pressByTestId(tileId);
        const [config] = vi.mocked(Modal.show).mock.calls[0] ?? [];
        expect(config?.props?.items[0]).toMatchObject({ kind: 'video', title: t('screenCapture.recording.title'),
            fileName: 'browser-recording-browser_recording_87a6e3e2.mp4' });
    });

    it('renders unavailable media failure rows with translated accessible state', async () => {
        const { t } = await import('@/text');

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'failure-0',
                    status: 'unavailable',
                    name: 'generated.png',
                    mimeType: 'image/png',
                    category: 'generated',
                    role: 'output',
                    failureCode: 'invalid_source_file',
                }]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tile = screen.findByTestId('message-session-media-inline-image-unavailable:failure-0');

        expect(tile?.props.accessibilityRole).toBe('image');
        expect(tile?.props.accessibilityLabel).toBe(t('files.sessionMedia.unavailableImageA11y', { name: 'generated.png' }));
        expect(screen.getTextContent()).toContain(t('files.sessionMedia.previewUnavailableA11y'));
    });

    it('exposes inline image tiles as accessible translated buttons', async () => {
        const { t } = await import('@/text');

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'media-1',
                    name: 'diagram.png',
                    path: '.happier/uploads/generated/session-1/message-1/diagram.png',
                    mimeType: 'image/png',
                    sizeBytes: 42,
                    category: 'generated',
                    role: 'output',
                }]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tile = screen.findByTestId('message-session-media-inline-image:.happier/uploads/generated/session-1/message-1/diagram.png');

        expect(tile?.props.accessibilityRole).toBe('button');
        expect(tile?.props.accessibilityLabel).toBe(t('files.sessionMedia.generatedImageA11y', { name: 'diagram.png' }));
    });

    it.each([false, true])('fills the tile when expo-image reports intrinsic dimensions, in the picture’s shape or a square (%s)', async (squares) => {
        const path = '.happier/uploads/generated/session-1/message-1/wide.png';
        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'media-wide',
                    name: 'wide.png',
                    path,
                    mimeType: 'image/png',
                    sizeBytes: 42,
                    category: 'generated',
                    role: 'output',
                }]}
                onOpenPath={() => {}}
                fileOpenEnabled
                squares={squares}
                mediaPreviewEnabled
            />,
        );

        await vi.waitFor(() => expect(screen.findByTestId(`message-session-media-inline-image-preview:${path}`)?.type).toBe('ExpoImage'));
        const preview = screen.findByTestId(`message-session-media-inline-image-preview:${path}`);
        expect(preview?.type).toBe('ExpoImage');
        expect(preview?.props.contentFit).toBe(squares ? 'cover' : 'contain');
        expect(fileSystem.files.get(preview?.props.source.uri)).toEqual([97, 98, 99]);

        await act(async () => {
            preview?.props.onLoad({
                cacheType: 'none',
                source: {
                    url: 'blob:preview',
                    width: 1600,
                    height: 900,
                    mediaType: 'image/png',
                },
            });
        });

        const tile = screen.findByTestId(`message-session-media-inline-image:${path}`);
        expect(StyleSheet.flatten(tile?.props.style)).toMatchObject(squares ? { aspectRatio: 1 } : { width: 220, height: 124 });
    });

    it('opens available previews using indexes that skip unavailable failure rows', async () => {
        const { Modal } = await import('@/modal');

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'failure-0',
                    status: 'unavailable',
                    name: 'missing.png',
                    category: 'generated',
                    role: 'output',
                    failureCode: 'invalid_source_file',
                }, {
                    id: 'media-1',
                    status: 'available',
                    name: 'first.png',
                    path: '.happier/uploads/generated/session-1/message-1/first.png',
                    mimeType: 'image/png',
                    sizeBytes: 42,
                    category: 'generated',
                    role: 'output',
                }, {
                    id: 'media-2',
                    status: 'available',
                    name: 'second.png',
                    path: '.happier/uploads/generated/session-1/message-1/second.png',
                    mimeType: 'image/png',
                    sizeBytes: 43,
                    category: 'generated',
                    role: 'output',
                }]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        await vi.waitFor(() => expect(screen.findByTestId('message-session-media-inline-image-preview:.happier/uploads/generated/session-1/message-1/first.png')).not.toBeNull());
        vi.mocked(Modal.show).mockClear();
        screen.pressByTestId('message-session-media-inline-image:.happier/uploads/generated/session-1/message-1/first.png');

        expect(Modal.show).toHaveBeenCalledTimes(1);
        const [config] = vi.mocked(Modal.show).mock.calls[0] ?? [];
        expect(config?.props?.items).toHaveLength(2);
        expect(config?.props?.items.map((item: { kind: string }) => item.kind)).toEqual(['image', 'image']);
        expect(config?.props?.items[0].targetSession).toEqual({ serverId: fixture.scope.serverId, sessionId: 's1' });
        expect(config?.props?.initialIndex).toBe(0);
    });

    it('exposes a translated unavailable hint when an inline image preview is missing', async () => {
        rejectDownloads = true;

        const { t } = await import('@/text');

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'media-1',
                    name: 'input.png',
                    path: '.happier/uploads/attachments/session-1/message-1/input.png',
                    mimeType: 'image/png',
                    sizeBytes: 42,
                    category: 'attachment',
                    role: 'input',
                }]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        await vi.waitFor(() => expect(screen.findByTestId('message-session-media-inline-image:.happier/uploads/attachments/session-1/message-1/input.png')?.props.accessibilityHint)
            .toBe(t('files.sessionMedia.previewUnavailableA11y')));
        const tile = screen.findByTestId('message-session-media-inline-image:.happier/uploads/attachments/session-1/message-1/input.png');

        expect(tile?.props.accessibilityRole).toBe('button');
        expect(tile?.props.accessibilityLabel).toBeTruthy();
        expect(tile?.props.accessibilityHint).toBe(t('files.sessionMedia.previewUnavailableA11y'));
    });

    it('shows the existing unavailable state when a downloaded image cannot decode', async () => {
        const { t } = await import('@/text');
        const path = '.happier/uploads/artifacts/undecodable.png';
        const onOpenPath = vi.fn();
        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{ id: 'media-invalid', name: 'undecodable.png', path, mimeType: 'image/png',
                    sizeBytes: 3, category: 'tool-artifact', role: 'output' }]}
                onOpenPath={onOpenPath}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );
        const previewId = `message-session-media-inline-image-preview:${path}`;
        await vi.waitFor(() => expect(screen.findByTestId(previewId)).not.toBeNull());

        await act(async () => { screen.findByTestId(previewId)?.props.onError({ error: 'Could not decode image' }); });

        expect(screen.getTextContent()).toContain(t('files.sessionMedia.noPreview'));
        expect(screen.findByTestId(previewId)).toBeNull();
        screen.pressByTestId(`message-session-media-inline-image:${path}`);
        expect(onOpenPath).toHaveBeenCalledWith(path);
    });

    it('does not announce an unavailable image as actionable when file opening is unavailable', async () => {
        rejectDownloads = true;

        const path = '.happier/uploads/generated/session-1/message-1/missing.png';
        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[{
                    id: 'media-missing',
                    name: 'missing.png',
                    path,
                    mimeType: 'image/png',
                    sizeBytes: 42,
                    category: 'generated',
                    role: 'output',
                }]}
                onOpenPath={() => {
                    throw new Error('file opening is unavailable');
                }}
                fileOpenEnabled={false}
                mediaPreviewEnabled
            />,
        );

        await vi.waitFor(() => expect(screen.findByTestId(`message-session-media-inline-image:${path}`)?.props.accessibilityRole).toBe('image'));
        const tile = screen.findByTestId(`message-session-media-inline-image:${path}`);
        expect(tile?.props.accessibilityRole).toBe('image');
        expect(tile?.props.onPress).toBeUndefined();
    });
});
