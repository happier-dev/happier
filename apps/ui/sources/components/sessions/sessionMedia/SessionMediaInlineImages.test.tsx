import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { installUnistylesMock } from '@/dev/testkit/mocks/unistyles';
import { createTextModuleMock } from '@/dev/testkit/mocks/text';

import type { SessionImagePreviewState } from '@/components/sessions/files/content/imagePreview/useSessionImagePreview';

import { installSessionAttachmentCommonModuleMocks } from '../attachments/sessionAttachmentTestHelpers';

const flashListCompatMockState = vi.hoisted(() => ({
    mappingKeyCalls: [] as Array<Readonly<{ index: number; itemKey: string | number | bigint }>>,
}));
const platformState = vi.hoisted(() => ({ os: 'web' as 'web' | 'ios' }));
const useSessionImagePreviewSpy = vi.hoisted(() => vi.fn((): SessionImagePreviewState => ({
    status: 'loaded',
    uri: 'blob:preview',
    svgXml: null,
    error: null,
})));

installSessionAttachmentCommonModuleMocks({
    reactNative: installReactNativeWebMock({
        Platform: {
            get OS() {
                return platformState.os;
            },
        },
    }),
    unistyles: installUnistylesMock({
        theme: { colors: { textSecondary: '#bbb', divider: '#222', surfaceHighest: '#111' } },
    }),
    text: () => createTextModuleMock({
        translate: (key, params) => `${key}:${String(params?.name ?? '')}`,
    }),
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

// Parsing stays real; only the native drawing view is replaced.
vi.mock('react-native-svg', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react-native-svg')>()),
    SvgAst: 'SvgAst',
}));

vi.mock('@/components/sessions/attachments/preview/AttachmentImagePreviewModal', () => ({
    AttachmentImagePreviewModal: () => null,
}));

vi.mock('@/components/sessions/files/content/imagePreview/useSessionImagePreview', () => ({
    useSessionImagePreview: useSessionImagePreviewSpy,
}));

vi.mock('@/components/ui/lists/flashListCompat/FlashListCompat', () => ({
    useMappingHelper: () => ({
        getMappingKey: (itemKey: string | number | bigint, index: number) => {
            flashListCompatMockState.mappingKeyCalls.push({ itemKey, index });
            return index;
        },
    }),
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
}

describe('SessionMediaInlineImages', () => {
    beforeEach(() => {
        flashListCompatMockState.mappingKeyCalls = [];
        platformState.os = 'web';
        useSessionImagePreviewSpy.mockClear();
    });

    it('routes inline image keys through the FlashList mapping helper', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');

        const media = [
            {
                id: 'media-1',
                name: 'first.png',
                path: '.happier/uploads/generated/message-1/first.png',
                mimeType: 'image/png',
                sizeBytes: 10,
                category: 'generated' as const,
                role: 'output' as const,
            },
            {
                id: 'media-2',
                name: 'second.png',
                path: '.happier/uploads/generated/message-1/second.png',
                mimeType: 'image/png',
                sizeBytes: 10,
                category: 'generated' as const,
                role: 'output' as const,
            },
        ];

        await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={media}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        expect(flashListCompatMockState.mappingKeyCalls).toEqual([
            { itemKey: `${media[0].path}:${media[0].name}`, index: 0 },
            { itemKey: `${media[1].path}:${media[1].name}`, index: 1 },
        ]);
    });

    it('adds translated accessibility labels to generated image tiles', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');

        const media = {
            id: 'media-1',
            name: 'cat.png',
            path: '.happier/uploads/generated/message-1/cat.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            category: 'generated' as const,
            role: 'output' as const,
        };

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[media]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tile = screen.findByTestId(`message-session-media-inline-image:${media.path}`);

        expect(tile).not.toBeNull();
        expect(tile?.props.accessibilityLabel).toBe('files.sessionMedia.generatedImageA11y:cat.png');
    });

    it('uses the generated description in the existing accessible image label', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');
        const media = {
            id: 'media-description',
            name: 'diagram.png',
            description: 'Architecture diagram',
            path: '.happier/uploads/generated/message-1/diagram.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            category: 'generated' as const,
            role: 'output' as const,
        };

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[media]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        expect(screen.findByTestId(`message-session-media-inline-image:${media.path}`)?.props.accessibilityLabel)
            .toBe('files.sessionMedia.generatedImageA11y:Architecture diagram');
    });

    it('bounds generated descriptions used by assistive technology', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');
        const media = {
            id: 'media-long-description',
            name: 'diagram.png',
            description: 'a'.repeat(2_000),
            path: '.happier/uploads/generated/message-1/long.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            category: 'generated' as const,
            role: 'output' as const,
        };
        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[media]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );
        const label = screen.findByTestId(`message-session-media-inline-image:${media.path}`)?.props.accessibilityLabel;

        expect(label).toBe(`files.sessionMedia.generatedImageA11y:${'a'.repeat(512)}`);
    });

    it('uses attachment-specific accessibility labels for attachment image tiles', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');

        const media = {
            id: 'media-2',
            name: 'upload.png',
            path: '.happier/uploads/messages/message-1/upload.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            category: 'attachment' as const,
            role: 'input' as const,
        };

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[media]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tile = screen.findByTestId(`message-session-media-inline-image:${media.path}`);

        expect(tile).not.toBeNull();
        expect(tile?.props.accessibilityLabel).toBe('files.sessionMedia.attachmentImageA11y:upload.png');
    });

    it('preserves transcript image aspect ratios when dimensions are available', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');

        const media = {
            id: 'media-3',
            name: 'wide.png',
            path: '.happier/uploads/generated/message-1/wide.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            width: 1600,
            height: 900,
            category: 'generated' as const,
            role: 'output' as const,
        };

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[media]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tile = screen.findByTestId(`message-session-media-inline-image:${media.path}`);
        const preview = screen.findByTestId(`message-session-media-inline-image-preview:${media.path}`);

        expect(flattenStyle(tile?.props.style)).toMatchObject({
            width: 220,
            height: 124,
        });
        expect(preview?.props.resizeMode).toBe('contain');
    });

    it('preserves transcript image aspect ratios after loaded previews report dimensions', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');

        const media = {
            id: 'media-4',
            name: 'tall.png',
            path: '.happier/uploads/messages/message-1/tall.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            category: 'attachment' as const,
            role: 'input' as const,
        };

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="s1"
                media={[media]}
                onOpenPath={() => {}}
                fileOpenEnabled
                mediaPreviewEnabled
            />,
        );

        const tileTestID = `message-session-media-inline-image:${media.path}`;
        const previewTestID = `message-session-media-inline-image-preview:${media.path}`;

        expect(flattenStyle(screen.findByTestId(tileTestID)?.props.style)).toMatchObject({
            width: 84,
            height: 84,
        });

        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId(previewTestID), 'onLoad', {
                nativeEvent: {
                    source: { width: 900, height: 1600 },
                },
            });
        });

        expect(flattenStyle(screen.findByTestId(tileTestID)?.props.style)).toMatchObject({
            width: 90,
            height: 160,
        });
    });

    it('shows progress on an image tile only while its picture is being downloaded', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');
        const media = [{
            name: 'photo.jpg',
            path: '.happier/uploads/messages/message-1/photo.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 10,
            category: 'attachment' as const,
            role: 'input' as const,
        }];
        const renderTile = async (preview: SessionImagePreviewState) => {
            useSessionImagePreviewSpy.mockReturnValueOnce(preview);
            return await renderScreen(
                <SessionMediaInlineImages sessionId="s1" media={media} onOpenPath={() => {}} fileOpenEnabled mediaPreviewEnabled />,
            );
        };
        const spinnerTestID = `message-session-media-inline-image-loading:${media[0].path}`;

        const loading = await renderTile({ status: 'loading', uri: null, error: null });
        expect(loading.findAllHostsByTestId(spinnerTestID)).toHaveLength(1);

        const failed = await renderTile({ status: 'error', uri: null, error: 'Machine disconnected' });
        expect(failed.findAllHostsByTestId(spinnerTestID)).toHaveLength(0);

        const loaded = await renderTile({ status: 'loaded', uri: 'blob:photo', svgXml: null, error: null });
        expect(loaded.findAllHostsByTestId(spinnerTestID)).toHaveLength(0);
    });

    it('explains an SVG that cannot be drawn safely on native instead of leaving its tile empty', async () => {
        platformState.os = 'ios';
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');
        const media = [{
            name: 'chart.svg',
            path: '.happier/uploads/messages/message-1/chart.svg',
            mimeType: 'image/svg+xml',
            sizeBytes: 64,
            category: 'attachment' as const,
            role: 'input' as const,
        }];
        const onOpenPath = vi.fn();
        const renderTile = async (svgXml: string) => {
            useSessionImagePreviewSpy.mockReturnValueOnce({ status: 'loaded', uri: 'file:///cache/chart.svg', svgXml, error: null });
            return await renderScreen(
                <SessionMediaInlineImages sessionId="s1" media={media} onOpenPath={onOpenPath} fileOpenEnabled mediaPreviewEnabled />,
            );
        };
        const tileTestID = `message-session-media-inline-image:${media[0].path}`;
        const unavailable = 'files.sessionMedia.imageUnavailable';

        const drawable = await renderTile('<svg><rect width="1" height="1"/></svg>');
        expect(drawable.getTextContent()).not.toContain(unavailable);

        const rejected = await renderTile('<svg><foreignObject/></svg>');
        expect(rejected.getTextContent()).toContain(unavailable);
        expect(rejected.findByTestId(tileTestID)?.props.accessibilityLabel).toContain(unavailable);
        await act(async () => { rejected.pressByTestId(tileTestID); });
        expect(onOpenPath).toHaveBeenCalledWith(media[0].path);
    });

    it('renders public media as inert metadata without invoking the preview hook', async () => {
        const { SessionMediaInlineImages } = await import('./SessionMediaInlineImages');
        const media = {
            id: 'media-public',
            name: 'public.png',
            path: '.happier/uploads/generated/message-1/public.png',
            mimeType: 'image/png',
            sizeBytes: 10,
            category: 'generated' as const,
            role: 'output' as const,
        };

        const screen = await renderScreen(
            <SessionMediaInlineImages
                sessionId="public-session"
                media={[media]}
                onOpenPath={() => {
                    throw new Error('public media must not open a file');
                }}
                fileOpenEnabled={false}
                mediaPreviewEnabled={false}
            />,
        );

        const tile = screen.findByTestId(`message-session-media-inline-image:${media.path}`);
        expect(tile?.type).toBe('View');
        expect(tile?.props.accessibilityRole).toBe('image');
        expect(tile?.props.onPress).toBeUndefined();
        expect(screen.findByTestId(`message-session-media-inline-image-preview:${media.path}`)).toBeNull();
        expect(useSessionImagePreviewSpy).not.toHaveBeenCalled();
    });
});
