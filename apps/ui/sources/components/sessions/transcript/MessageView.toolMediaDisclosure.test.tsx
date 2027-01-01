import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPartialStorageModuleMock, renderScreen, standardCleanup } from '@/dev/testkit';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import type { ToolCallMessage } from '@/sync/domains/messages/messageTypes';
import { deriveTranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

let platformOS: 'web' | 'android' = 'web';
let chromeMode: 'cards' | 'activity_feed' = 'cards';
let collapsedDetail: 'title' | 'summary' = 'title';

installMessageViewCommonModuleMocks({
    reactNative: installReactNativeWebMock({ Platform: { get OS() { return platformOS; } } }),
    storage: async (importOriginal) => createPartialStorageModuleMock(importOriginal, {
        useSetting: (key: keyof typeof settingsDefaults) => {
            if (key === 'toolViewTimelineChromeMode') return chromeMode;
            if (key === 'toolViewDetailLevelDefault' || key === 'toolViewDetailLevelDefaultLocalControl') return collapsedDetail;
            if (key === 'toolViewTapAction') return 'expand';
            if (key === 'toolViewTimelineFeedDefaultExpanded') return false;
            return settingsDefaults[key];
        },
    }),
});

vi.mock('expo-file-system', async () => {
    const { createExpoFileSystemMock } = await import('@/dev/testkit/mocks/expoFileSystem');
    return createExpoFileSystemMock().module;
});

const invalidSvg = '<svg><path></svg>';

// Supply the daemon file bytes while exercising the real preview loader and tool renderers.
vi.mock(import('@/sync/domains/transfers/runtime/bulkTransferPipeline'), async (importOriginal) => ({
    ...await importOriginal(),
    downloadDaemonSessionFileToDestination: async ({ request, destination }) => {
        const image = request.path.endsWith('.svg')
            ? Buffer.from(invalidSvg)
            : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64');
        await destination.writeBytes(image);
        await destination.close();
        return { ok: true, name: request.path, sizeBytes: image.length };
    },
}));

afterEach(async () => {
    await standardCleanup();
    platformOS = 'web';
});

const DETAILS_UNAVAILABLE = 'tools.workflowActivityView.unavailable';

function createImageRead(path: string, sizeBytes = 80, mimeType = 'image/png'): ToolCallMessage {
    return {
        kind: 'tool-call', id: 'read-image', localId: null, createdAt: 1, children: [],
        tool: { id: 'read-1', name: 'Read', state: 'completed', input: { file_path: 'comparison.png' }, createdAt: 1, startedAt: 1, completedAt: 2, description: null, result: {} },
        meta: { happierMedia: { kind: 'session_media.v1', payload: { media: [{
            id: 'media-1', role: 'output', category: 'tool-artifact', mediaKind: 'image',
            mimeType, name: 'comparison.png', path, sizeBytes,
            origin: { source: 'tool-output', toolCallId: 'read-1' },
        }] } } },
    };
}

describe('tool-result media disclosure', () => {
    it.each([
        { mode: 'cards', viewer: 'owner' },
        { mode: 'cards', viewer: 'public' },
        { mode: 'activity_feed', viewer: 'owner' },
        { mode: 'activity_feed', viewer: 'public' },
    ] as const)('mounts media only inside expanded $mode tool details ($viewer)', async ({ mode, viewer }) => {
        chromeMode = mode;
        const interaction = deriveTranscriptInteraction(viewer === 'public'
            ? { kind: 'public' }
            : { kind: 'session', accessLevel: 'admin', canApprovePermissions: true });
        const { MessageView } = await import('./MessageView');
        const path = '.happier/uploads/artifacts/read-image/comparison.png';
        const tileId = `message-session-media-inline-image:${path}`;
        const previewId = `message-session-media-inline-image-preview:${path}`;
        const message = createImageRead(path);
        for (const detail of ['title', 'summary'] as const) {
            collapsedDetail = detail;
            const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" interaction={interaction} />);
            expect(screen.findByTestId(tileId)).toBeNull();
            // A collapsed preview has no image in it, so it must not be left blank.
            expect(screen.getTextContent().includes(DETAILS_UNAVAILABLE)).toBe(detail === 'summary');
            const header = mode === 'cards' ? 'tool-view-header-primary' : 'tool-timeline-row';
            await act(async () => { screen.pressByTestId(header); });
            expect(screen.findByTestId(tileId)).not.toBeNull();
            if (viewer === 'owner') {
                await vi.waitFor(() => expect(screen.findByTestId(previewId)).not.toBeNull());
            } else {
                expect(screen.findByTestId(previewId)).toBeNull();
            }
            expect(screen.getTextContent().includes(DETAILS_UNAVAILABLE)).toBe(viewer === 'public');
            await act(async () => { screen.pressByTestId(header); });
            expect(screen.findByTestId(tileId)).toBeNull();
            expect(screen.getTextContent().includes(DETAILS_UNAVAILABLE)).toBe(detail === 'summary');
            await screen.unmount();
        }
    });

    it('explains an unavailable image preview where it would have displayed the image', async () => {
        chromeMode = 'cards';
        collapsedDetail = 'title';
        const { MessageView } = await import('./MessageView');
        const path = '.happier/uploads/artifacts/read-image/too-large.png';
        const message = createImageRead(path, settingsDefaults.filesImagePreviewMaxBytes + 1);
        const interaction = deriveTranscriptInteraction({ kind: 'session', accessLevel: 'admin', canApprovePermissions: true });
        const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" interaction={interaction} />);
        await act(async () => { screen.pressByTestId('tool-view-header-primary'); });
        expect(screen.findByTestId(`message-session-media-inline-image:${path}`)).not.toBeNull();
        expect(screen.findByTestId(`message-session-media-inline-image-preview:${path}`)).toBeNull();
        expect(screen.getTextContent()).toContain('files.sessionMedia.imageUnavailable');
        expect(screen.getTextContent()).not.toContain(DETAILS_UNAVAILABLE);
    });

    it('explains a Read image rejected by the platform decoder after download', async () => {
        chromeMode = 'cards';
        collapsedDetail = 'title';
        const { MessageView } = await import('./MessageView');
        const path = '.happier/uploads/artifacts/read-image/undecodable.png';
        const message = createImageRead(path);
        const interaction = deriveTranscriptInteraction({ kind: 'session', accessLevel: 'admin', canApprovePermissions: true });
        const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" interaction={interaction} />);
        await act(async () => { screen.pressByTestId('tool-view-header-primary'); });
        const previewId = `message-session-media-inline-image-preview:${path}`;
        await vi.waitFor(() => expect(screen.findByTestId(previewId)).not.toBeNull());

        // The platform decoder can reject a source even after a successful transfer.
        await act(async () => {
            screen.findByTestId(previewId)?.props.onError?.({ nativeEvent: { error: 'Could not decode image' } });
        });

        expect(screen.getTextContent()).toContain('files.sessionMedia.imageUnavailable');
        expect(screen.findByTestId(previewId)).toBeNull();
        expect(screen.getTextContent()).not.toContain(DETAILS_UNAVAILABLE);
    });

    it('explains a downloaded SVG rejected by the native SVG renderer', async () => {
        chromeMode = 'cards';
        collapsedDetail = 'title';
        const { MessageView } = await import('./MessageView');
        const path = '.happier/uploads/artifacts/read-image/unsupported.svg';
        const message = createImageRead(path, Buffer.byteLength(invalidSvg), 'image/svg+xml');
        const interaction = deriveTranscriptInteraction({ kind: 'session', accessLevel: 'admin', canApprovePermissions: true });
        platformOS = 'android';
        const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" interaction={interaction} />);
        await act(async () => { screen.pressByTestId('tool-view-header-primary'); });
        expect(screen.findByTestId(`message-session-media-inline-image:${path}`)).not.toBeNull();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('files.sessionMedia.imageUnavailable'));
        expect(screen.getTextContent()).not.toContain(DETAILS_UNAVAILABLE);
    });

    it.each(['cards', 'activity_feed'] as const)('says details are unavailable when an expanded %s read returned nothing', async (mode) => {
        chromeMode = mode;
        collapsedDetail = 'title';
        const { MessageView } = await import('./MessageView');
        const message: ToolCallMessage = {
            kind: 'tool-call', id: 'read-nothing', localId: null, createdAt: 1, children: [],
            tool: { id: 'read-2', name: 'Read', state: 'completed', input: { file_path: 'empty.txt' }, createdAt: 1, startedAt: 1, completedAt: 2, description: null, result: {} },
        };
        const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" interaction={deriveTranscriptInteraction({ kind: 'public' })} />);
        await act(async () => { screen.pressByTestId(mode === 'cards' ? 'tool-view-header-primary' : 'tool-timeline-row'); });
        expect(screen.getTextContent()).toContain(DETAILS_UNAVAILABLE);
    });
});
