import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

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
});
