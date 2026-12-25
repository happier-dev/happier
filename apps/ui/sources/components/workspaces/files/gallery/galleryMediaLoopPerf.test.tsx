import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen } from '@/dev/testkit';
import { classifyGalleryFile, groupGalleryMedia } from '@/hooks/workspaces/files/gallery/galleryModel';

const mockState = vi.hoisted(() => ({
    videoFrameCalls: 0,
    galleryPreviewInputCalls: 0,
    /** The pictures drawn since the last reset. */
    drawnItems: new Set<string>(),
    previewMode: 'real' as 'real' | 'loaded-video',
    listRenderItem: null as unknown,
    listExtraData: null as unknown,
    listRenderCalls: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    const captured = createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(),
        renderItems: true,
    });
    const OriginalLegendList = (captured.module as Record<string, unknown>).LegendList as React.ComponentType<Record<string, unknown>>;
    return {
        ...captured.module,
        LegendList: (props: Record<string, unknown>) => {
            mockState.listRenderCalls += 1;
            mockState.listRenderItem = props.renderItem;
            mockState.listExtraData = props.extraData;
            return React.createElement(OriginalLegendList, props);
        },
    };
});

vi.mock('@/components/workspaces/files/file/videoFrameAccess', () => ({
    withVideoFrameSource: async (
        uri: string,
        operation: (controls: { seekTo: (t: number) => void; readFrame: (opts?: { timeSeconds?: number; width?: number }) => Promise<{ uri: string; width: number; height: number; timeSeconds: number; durationSeconds?: number }> }) => Promise<unknown>,
    ) => {
        mockState.videoFrameCalls += 1;
        return await operation({
            seekTo: () => {},
            readFrame: async () => ({
                uri: `data:image/png;base64,poster-${uri}`,
                width: 320,
                height: 180,
                timeSeconds: 0,
                durationSeconds: 12,
            }),
        });
    },
}));

vi.mock('@/hooks/workspaces/files/gallery/galleryStage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/hooks/workspaces/files/gallery/galleryStage')>();
    return {
        ...actual,
        createGalleryPreviewInput: (...args: Parameters<typeof actual.createGalleryPreviewInput>) => {
            mockState.galleryPreviewInputCalls += 1;
            mockState.drawnItems.add(args[0].id);
            const result = actual.createGalleryPreviewInput(...args);
            if (mockState.previewMode === 'loaded-video' && args[0].kind === 'video') {
                return {
                    ...result,
                    source: { kind: 'uri' as const, uri: `blob:video-${args[0].id}` },
                };
            }
            return result;
        },
    };
});

const { GalleryGrid, GalleryFootLine } = await import('./GalleryGrid');
const { useFilePreviewSource } = await import('@/components/ui/media/useFilePreviewSource');
const { prepareAttachmentPayloads } = await import('@/sync/domains/attachments/prepareAttachmentPayloads');
const { HappierUiEnvironmentProvider, projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');

const environment = projectHappierUiEnvironment(createSurfaceContextFixture());
const inUi = (element: React.ReactElement) => (
    <HappierUiEnvironmentProvider environment={environment}>{element}</HappierUiEnvironmentProvider>
);

const scope = { serverId: 'server-perf', machineId: 'machine-perf', rootPath: '/repo' };

function buildGalleryFixture(count: number, kind: 'image' | 'video' = 'image') {
    const baseMs = new Date('2026-11-20T10:00:00').getTime();
    const ext = kind === 'video' ? 'mp4' : 'png';
    return groupGalleryMedia(
        Array.from({ length: count }, (_, index) =>
            classifyGalleryFile(
                {
                    name: `item-${String(index).padStart(3, '0')}.${ext}`,
                    path: `shots/item-${String(index).padStart(3, '0')}.${ext}`,
                    sizeBytes: 1024,
                    modifiedMs: baseMs + index * 1_000,
                },
                scope,
                'folder',
            )!,
        ),
    );
}

async function triggerGridLayout(screen: Awaited<ReturnType<typeof renderScreen>>, width: number) {
    const root = screen.findAll((node) => typeof node.props.onLayout === 'function')[0]!;
    await act(async () => {
        root.props.onLayout({ nativeEvent: { layout: { width, height: 900, x: 0, y: 0 } } });
    });
}

afterEach(() => {
    mockState.videoFrameCalls = 0;
    mockState.galleryPreviewInputCalls = 0;
    mockState.previewMode = 'real';
    vi.restoreAllMocks();
});

describe('UI attachments, media gallery & preview loop performance cost contracts (W26-S)', () => {
    it('useFilePreviewSource returns loaded synchronously on cache hit (0 loading flash, 1 render, 0 refetches)', async () => {
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:w26s-cached-img-1');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        let readCalls = 0;
        const lifetime = {
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };
        const source = {
            kind: 'resource' as const,
            id: 'w26s-resource-sync-hit-1',
            name: 'shot.png',
            readBytes: async () => {
                readCalls += 1;
                return new Uint8Array([137, 80, 78, 71]);
            },
            lifetime,
        };

        const first = await renderHook(() =>
            useFilePreviewSource({
                enabled: true,
                source,
                cacheScopeId: 'w26s-sync-hit-scope',
                cacheKey: 'sha256:w26s-sync-hit-1',
                mimeType: 'image/png',
            }),
        );
        await vi.waitFor(() => expect(first.getCurrent().status).toBe('loaded'));
        expect(readCalls).toBe(1);
        expect(createObjectURL).toHaveBeenCalledTimes(1);
        await first.unmount();

        // Reopen lightbox / remount tile with the exact same cached key.
        const observedStatuses: string[] = [];
        const second = await renderHook(() => {
            const state = useFilePreviewSource({
                enabled: true,
                source,
                cacheScopeId: 'w26s-sync-hit-scope',
                cacheKey: 'sha256:w26s-sync-hit-1',
                mimeType: 'image/png',
            });
            observedStatuses.push(state.status);
            return state;
        });
        try {
            expect(second.getCurrent().status).toBe('loaded');
            // Before fix: ['loading', 'loaded'] (2 renders + loading spinner flash!).
            // After fix: ['loaded'] (1 render, 0 loading flash, 0 refetches).
            expect(observedStatuses).toEqual(['loaded']);
            expect(readCalls).toBe(1);
        } finally {
            await second.unmount();
        }
    });

    it('GalleryGrid selection change & fresh foot element keep VirtualizedList extraData/renderItem stable (0 full-grid invalidations)', async () => {
        const { sections, items } = buildGalleryFixture(40, 'image');
        const onOpenItem = vi.fn();

        const renderGrid = (selectedItemId: string | null, footTick: number) =>
            inUi(
                <GalleryGrid
                    folders={[]}
                    sections={sections}
                    loading={false}
                    stale
                    insetPx={12}
                    selectedItemId={selectedItemId}
                    onOpenItem={onOpenItem}
                    foot={<GalleryFootLine icon="info" text={`Foot ${footTick}`} />}
                />,
            );

        const screen = await renderScreen(renderGrid(null, 1));
        try {
            await triggerGridLayout(screen, 400);
            expect(mockState.galleryPreviewInputCalls).toBe(40);
            const initialRenderItem = mockState.listRenderItem;
            const initialExtraData = mockState.listExtraData;

            // Selecting one tile + passing a fresh foot element (as SessionMediaGalleryView does)
            // must NOT invalidate VirtualizedList renderItem / extraData across all rows!
            mockState.drawnItems.clear();
            await screen.update(renderGrid(items[0]!.id, 2));
            expect(mockState.listRenderItem).toBe(initialRenderItem);
            expect(mockState.listExtraData).toBe(initialExtraData);
            expect([...mockState.drawnItems]).toEqual([items[0]!.id]);

            // Switching selection from item 0 to item 1 must only re-render those 2 tiles and keep extraData stable.
            mockState.drawnItems.clear();
            await screen.update(renderGrid(items[1]!.id, 3));
            expect(mockState.listRenderItem).toBe(initialRenderItem);
            expect(mockState.listExtraData).toBe(initialExtraData);
            expect([...mockState.drawnItems].sort()).toEqual([items[0]!.id, items[1]!.id].sort());

            // Unrelated parent re-render with unchanged selection + fresh foot element: 0 tile renders, stable extraData.
            mockState.drawnItems.clear();
            await screen.update(renderGrid(items[1]!.id, 4));
            expect(mockState.listRenderItem).toBe(initialRenderItem);
            expect(mockState.listExtraData).toBe(initialExtraData);
            expect([...mockState.drawnItems]).toEqual([]);
        } finally {
            await screen.unmount();
        }
    });

    it('GalleryGrid caches video posters across remounts (6 mounts -> 1 video decode)', async () => {
        mockState.previewMode = 'loaded-video';
        const { sections } = buildGalleryFixture(1, 'video');

        for (let mountIndex = 0; mountIndex < 6; mountIndex += 1) {
            const screen = await renderScreen(
                inUi(
                    <GalleryGrid
                        folders={[]}
                        sections={sections}
                        loading={false}
                        stale={false}
                        insetPx={12}
                        onOpenItem={() => {}}
                    />,
                ),
            );
            await triggerGridLayout(screen, 340);
            await vi.waitFor(() => expect(mockState.videoFrameCalls).toBeGreaterThanOrEqual(1));
            await screen.unmount();
        }

        // Before fix: 6 video decoder spawns for the exact same URI across 6 mounts.
        // After fix: 1 video decode total (cached across remounts).
        expect(mockState.videoFrameCalls).toBe(1);
    });

    it('prepareAttachmentPayloads overlaps multi-file reads & hashes with bounded concurrency while preserving order', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const fileCount = 8;

        const entries = Array.from({ length: fileCount }, (_, index) => {
            const payload = new Uint8Array([index + 1, 2, 3, 4]);
            const fakeFile = {
                name: `doc-${index}.txt`,
                size: payload.byteLength,
                type: 'text/plain',
                slice: () => ({
                    arrayBuffer: async () => {
                        inFlight += 1;
                        maxInFlight = Math.max(maxInFlight, inFlight);
                        await new Promise((resolve) => setTimeout(resolve, 15));
                        inFlight -= 1;
                        return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
                    },
                }),
            } as unknown as File;
            return {
                relativePath: `sub/doc-${index}.txt`,
                source: { kind: 'web' as const, file: fakeFile },
            };
        });

        const prepared = await prepareAttachmentPayloads({
            drafts: [
                {
                    id: '00000000-0000-4000-8000-000000000001',
                    source: { kind: 'folder', name: 'bundle', mimeType: 'inode/directory', entries },
                },
            ],
            maxFileBytes: 1024 * 1024,
        });

        expect(prepared.attachments).toHaveLength(1);
        const folder = prepared.attachments[0]!;
        expect(folder.kind).toBe('folder');
        if (folder.kind !== 'folder') throw new Error('expected folder');
        expect(folder.entries.map((entry) => entry.relativePath)).toEqual(
            entries.map((entry) => entry.relativePath),
        );
        expect(prepared.sources).toHaveLength(fileCount);
        // Before fix: strictly serial (maxInFlight === 1). After fix: bounded parallel (>= 4).
        expect(maxInFlight).toBeGreaterThanOrEqual(4);
    });
});
