import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import { installQuickBase64Boundary } from '@/dev/testkit/mocks/quickBase64';
import type { ComposerRefV1 } from '@happier-dev/protocol';

vi.mock('react-native', async () => {
    const { createMeasuredImageMock, createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        Image: createMeasuredImageMock({ width: 40, height: 30 }),
        AccessibilityInfo: { isReduceMotionEnabled: async () => true },
    });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ settleTimingCallbacks: true, reactiveReactions: true });
});
vi.mock('@shopify/react-native-skia', async () => {
    const { createSkiaModuleMock } = await import('@/dev/testkit/mocks/skia');
    return createSkiaModuleMock().module;
});
// Font loading crosses the native asset boundary.
vi.mock('expo-asset', () => ({ Asset: { fromModule: () => ({ localUri: 'file:///inter.ttf' }) } }));

// Prepare the real presentation graph before timing the draft-to-stage interaction.
const { useAttachmentDraftManager } = await import('@/components/sessions/attachments/useAttachmentDraftManager');
const { projectAgentInputAttachmentRowItems } = await import('@/components/sessions/agentInput/agentInputContracts');
const { AgentInputAttachmentsRow } = await import('@/components/sessions/agentInput/components/AgentInputAttachmentsRow');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
await import('@/components/ui/media/stage/MediaStage');

describe('Composer draft media stage', () => {
    it('opens the video player with the bytes of a clip recovered in the draft', async () => {
        const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
        function DraftRow() {
            const manager = useAttachmentDraftManager({ enabled: true, maxFileBytes: 24, initialDrafts: [{
                id: 'clip', status: 'pending', source: { kind: 'memory', name: 'Capture.mp4', bytes, mimeType: 'video/mp4' },
            }] });
            return <AgentInputAttachmentsRow items={projectAgentInputAttachmentRowItems({ transferAttachments: manager.agentInputAttachments })} />;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider><DraftRow /></ModalProvider></InjectedAuthProvider>);
        try {
            await screen.pressByTestIdAsync('agent-input-attachment-video:clip');
            await act(async () => { await vi.dynamicImportSettled(); });
            const player = screen.find(node => node.props.testID === 'media-stage-video' && node.props.props?.kind === 'video');
            expect(player.props.props.source).toMatchObject({
                mimeType: 'video/mp4', source: { kind: 'bytes', name: 'Capture.mp4', bytes },
            });
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { mimeType: 'image/png', boards: 1 },
        { mimeType: 'image/jpeg', boards: 0 },
    ])('keeps $mimeType presentation from draft intake through the real row and stage', async ({ mimeType, boards }) => {
        // The draft owns this pre-materialized URI. A filename or URI extension cannot supply its MIME.
        function DraftRow() {
            const manager = useAttachmentDraftManager({ enabled: true, maxFileBytes: 24, initialDrafts: [{
                id: 'capture', status: 'pending', source: {
                    kind: 'memory', name: 'Capture', bytes: new Uint8Array([1, 2, 3]), mimeType, previewUri: 'blob:composer-capture',
                },
            }] });
            return <AgentInputAttachmentsRow items={projectAgentInputAttachmentRowItems({ transferAttachments: manager.agentInputAttachments })} />;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider><DraftRow /></ModalProvider></InjectedAuthProvider>);
        try {
            await screen.pressByTestIdAsync('agent-input-attachment-image:capture');
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(screen.findByTestId('media-stage-image')!.props.source).toEqual({ uri: 'blob:composer-capture' });
            await act(async () => screen.findByTestId('media-stage-image')!.props.onLoad({ source: { width: 100, height: 60 } }));
            expect(screen.findAllHostsByTestId('media-stage-image-checkerboard')).toHaveLength(boards);
        } finally {
            await screen.unmount();
        }
    });

    it('updates and refocuses the second of two identical draft pictures', async () => {
        const { admitBase64ImageAttachmentDraft } = await import('@/components/sessions/attachments/attachmentDraftAdmission');
        const { StageAnnotateActions } = await import('@/components/ui/media/stage/MediaStageAnnotate');
        const { registerComposerPresentationTarget, useStableComposerPresentationTarget, readMountedComposerPickedAttachments } =
            await import('@/components/sessions/presentation/sessionComposerPresentationTargets');
        const { createHomeGovernanceHarness } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { syncSettings } = await import('@/sync/engine/settings/syncSettings');
        installQuickBase64Boundary();
        installImageAnnotationCanvasBoundary();
        installDisconnectedServerSocketBoundary();
        const home = createHomeGovernanceHarness();
        const serverUrl = 'https://composer-pictures.test';
        const accountId = 'account-a';
        const serverId = await home.addHome({ name: 'Pictures', serverUrl, accountId });
        const scope = { serverId, accountId };
        const connection = await restoreServerAccountForTest({ serverUrl, accountId, request: home.request });
        try {
            getStorage().setState({ profileScope: scope });
            await syncSettings({ credentials: connection.credentials, encryption: null, settingsScope: scope,
                pendingSettings: {}, clearPendingSettings: () => {} });
            const picture = { base64: 'AQID', name: 'Picture.png', maxFileBytes: 24 };
            const first = admitBase64ImageAttachmentDraft(picture)!;
            const second = admitBase64ImageAttachmentDraft(picture)!;
            const ref = { kind: 'newSession', instanceId: 'draft-pictures' } satisfies ComposerRefV1;
            const firstThumbnail = `agent-input-attachment-image:${first.id}`;
            const secondThumbnail = `agent-input-attachment-image:${second.id}`;
            const focused = vi.fn<(testID: string) => void>();

            function DraftRow() {
                const manager = useAttachmentDraftManager({ enabled: true, maxFileBytes: picture.maxFileBytes,
                    initialDrafts: [first, second], pictureEditAddress: () => ({ scope, ref }),
                });
                const target = useStableComposerPresentationTarget(ref, {
                    readRevision: manager.getDraftRevisionSnapshot, replace: manager.getDraftRevisionSnapshot,
                    readScope: () => scope, readPickedAttachments: () => manager,
                    readSnapshot: () => ({
                        revision: manager.getDraftRevisionSnapshot(), ref, text: '', references: [], attachments: [],
                        layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true },
                        state: { editable: true, submittable: true, submitting: false, focused: true, running: false },
                    }),
                });
                React.useEffect(() => registerComposerPresentationTarget(ref, target), [target]);
                return <AgentInputAttachmentsRow items={projectAgentInputAttachmentRowItems({ transferAttachments: manager.agentInputAttachments })} />;
            }

            const screen = await renderScreen(
                <InjectedAuthProvider credentials={connection.credentials}><ModalProvider><DraftRow /></ModalProvider></InjectedAuthProvider>,
                { createNodeMock: ({ props }) => props.testID === firstThumbnail || props.testID === secondThumbnail
                    ? { focus: () => focused(String(props.testID)) } : null },
            );
            try {
                await screen.pressByTestIdAsync(secondThumbnail);
                await act(async () => { await vi.dynamicImportSettled(); });
                await act(async () => screen.findByTestId('media-stage-image')!.props.onLoad({ source: { width: 40, height: 30 } }));
                await screen.pressByTestIdAsync('media-stage-annotate');
                const { annotator } = screen.findByType(StageAnnotateActions).props;
                const mark = { id: 'blur', kind: 'blur', rect: { x: 0, y: 0, width: 20, height: 20 }, size: 's' } as const;
                await act(async () => annotator.apply([{ kind: 'mark.add', mark }]));
                await screen.pressByTestIdAsync('media-stage-annotate-done');
                await vi.waitFor(() => expect(screen.findByTestId('media-stage')).toBeNull());

                const drafts = readMountedComposerPickedAttachments({ scope, ref, editable: true })!.getDraftsSnapshot();
                expect(drafts[0]).toBe(first);
                expect(drafts[1]).toMatchObject({ id: second.id, edit: { original: second.source, document: { marks: [mark] } } });
                expect(focused).toHaveBeenLastCalledWith(secondThumbnail);
            } finally {
                await screen.unmount();
            }
        } finally {
            await connection.dispose();
            vi.unstubAllGlobals();
        }
    });
});
