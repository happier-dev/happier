import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import { installQuickBase64Boundary } from '@/dev/testkit/mocks/quickBase64';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';

const V2_ATLAS_RGBA_BYTES = 1536 * 2288 * 4; // 14,057,472 B raw RGBA8888 (~18.74 MB with mipmaps)

const skiaCounters = vi.hoisted(() => ({
    fromUriCalls: 0,
    fromBytesCalls: 0,
    makeImageCalls: 0,
    disposedDataCount: 0,
    liveTextures: 0,
    peakLiveTextures: 0,
    disposedTextures: 0,
    nextId: 1,
    failNextFromUri: false,
    deferredFromUri: null as null | {
        promise: Promise<{ uri: string; dispose: () => void }>;
        resolve: (value: { uri: string; dispose: () => void }) => void;
    },
    reset() {
        this.fromUriCalls = 0;
        this.fromBytesCalls = 0;
        this.makeImageCalls = 0;
        this.disposedDataCount = 0;
        this.liveTextures = 0;
        this.peakLiveTextures = 0;
        this.disposedTextures = 0;
        this.nextId = 1;
        this.failNextFromUri = false;
        this.deferredFromUri = null;
    },
}));

const nativeFsState = vi.hoisted(() => ({
    files: new Map<string, { size: number; bytes?: Uint8Array }>(),
    openCalls: 0,
    closeCalls: 0,
    readBytesCalls: 0,
    readBytesTotal: 0,
    reset() {
        this.files.clear();
        this.openCalls = 0;
        this.closeCalls = 0;
        this.readBytesCalls = 0;
        this.readBytesTotal = 0;
    },
}));

vi.mock('@shopify/react-native-skia', async () => {
    const ReactMod = await import('react');
    const base = (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock();
    const makeSkData = (payload: { uri?: string; bytes?: Uint8Array }) => {
        let disposed = false;
        return {
            ...payload,
            dispose: () => {
                if (disposed) return;
                disposed = true;
                skiaCounters.disposedDataCount += 1;
            },
        };
    };
    const makeImageFromEncoded = (data: unknown) => {
        if (!data) return null;
        const id = skiaCounters.nextId++;
        let disposed = false;
        skiaCounters.makeImageCalls += 1;
        skiaCounters.liveTextures += 1;
        if (skiaCounters.liveTextures > skiaCounters.peakLiveTextures) {
            skiaCounters.peakLiveTextures = skiaCounters.liveTextures;
        }
        return {
            __skiaTextureId: id,
            width: () => 1536,
            height: () => 2288,
            dispose: () => {
                if (disposed) return;
                disposed = true;
                skiaCounters.liveTextures -= 1;
                skiaCounters.disposedTextures += 1;
            },
        };
    };
    const fromURI = async (uri: string) => {
        skiaCounters.fromUriCalls += 1;
        if (skiaCounters.failNextFromUri) {
            skiaCounters.failNextFromUri = false;
            throw new Error(`Skia.Data.fromURI failed for ${uri}`);
        }
        if (skiaCounters.deferredFromUri) {
            const deferred = skiaCounters.deferredFromUri;
            skiaCounters.deferredFromUri = null;
            return deferred.promise;
        }
        return makeSkData({ uri });
    };
    const fromBytes = (bytes: Uint8Array) => {
        skiaCounters.fromBytesCalls += 1;
        return makeSkData({ bytes });
    };
    // Faithful replica of @shopify/react-native-skia useRawData/useImage (unshared, no dispose).
    const useImage = (source: unknown) => {
        const [img, setImg] = ReactMod.useState<unknown>(null);
        ReactMod.useEffect(() => {
            if (source == null) {
                setImg(null);
                return;
            }
            let alive = true;
            const load = source instanceof Uint8Array
                ? Promise.resolve(makeImageFromEncoded(fromBytes(source)))
                : fromURI(String(source)).then((d) => makeImageFromEncoded(d));
            void load.then((decoded) => {
                if (alive) setImg(decoded);
            });
            return () => {
                alive = false;
            };
        }, [source]);
        return img;
    };
    return {
        ...base,
        Skia: {
            ...base.Skia,
            Data: {
                fromBytes,
                fromURI,
            },
            Image: {
                ...base.Skia.Image,
                MakeImageFromEncoded: makeImageFromEncoded,
            },
        },
        useImage,
    };
});

// Mirror Metro native platform resolution so PetPoseGrid renders PetSprite.native.
vi.mock('./PetSprite', async () => await import('./PetSprite.native'));

vi.mock('expo-file-system', () => ({
    File: class MockExpoFile {
        readonly uri: string;
        constructor(uri: string) {
            this.uri = uri;
        }
        get exists(): boolean {
            return nativeFsState.files.has(this.uri);
        }
        get size(): number {
            const entry = nativeFsState.files.get(this.uri);
            if (!entry) throw new Error(`ENOENT: ${this.uri}`);
            return entry.size;
        }
        open() {
            nativeFsState.openCalls += 1;
            const entry = nativeFsState.files.get(this.uri);
            if (!entry) throw new Error(`ENOENT: ${this.uri}`);
            return {
                size: entry.size,
                offset: 0 as number | null,
                readBytes: (length: number) => {
                    nativeFsState.readBytesCalls += 1;
                    nativeFsState.readBytesTotal += length;
                    if (entry.bytes) return entry.bytes.slice(0, length);
                    const fake = new Uint8Array(length);
                    fake[0] = 0xff;
                    fake[1] = 0xd8;
                    return fake;
                },
                close: () => {
                    nativeFsState.closeCalls += 1;
                },
            };
        }
    },
}));

describe('W55-C H6 Assets & Native Media Memory contracts', () => {
    beforeEach(() => {
        skiaCounters.reset();
        nativeFsState.reset();
        installQuickBase64Boundary();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('shares a single ref-counted Skia texture across all 9 PetPoseGrid cells and disposes it on last unmount', async () => {
        const { PetPoseGrid } = await import('./PetPoseGrid');
        const { PetSprite } = await import('./PetSprite.native');
        const bounds = { x: 5, y: 5, width: 182, height: 198 };

        const grid = await renderScreen(
            <PetPoseGrid
                testID="w55c-pose-grid"
                spritesheetSource="milo-v2.webp"
                spriteVersionNumber={2}
                opaqueBounds={bounds}
                size={48}
            />,
        );
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });

        const images = grid.root.findAllByType('SkiaImage' as never);
        expect(images).toHaveLength(9);
        const firstHandle = images[0]?.props.image;
        expect(firstHandle).toBeTruthy();
        for (const node of images) {
            expect(node.props.image).toBe(firstHandle);
        }

        // Core H6 cost contract: 9 cells decode 1 shared texture (14.06 MB raw RGBA vs 126.5 MB).
        expect(skiaCounters.fromUriCalls).toBe(1);
        expect(skiaCounters.makeImageCalls).toBe(1);
        expect(skiaCounters.disposedDataCount).toBe(1);
        expect(skiaCounters.peakLiveTextures).toBe(1);
        expect(skiaCounters.liveTextures).toBe(1);
        expect(skiaCounters.liveTextures * V2_ATLAS_RGBA_BYTES).toBe(V2_ATLAS_RGBA_BYTES);

        // Mounting a sibling PetSprite with the same spritesheet reuses the live texture.
        const sibling = await renderScreen(
            <PetSprite
                testID="w55c-sibling"
                frame={{ row: 0, frame: 0, cellWidth: 192, cellHeight: 208, state: 'idle' }}
                spriteVersionNumber={2}
                spritesheetSource={{ uri: 'milo-v2.webp' }}
                fit={{ box: 32, bounds }}
            />,
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(skiaCounters.makeImageCalls).toBe(1);
        expect(sibling.root.findByType('SkiaImage' as never).props.image).toBe(firstHandle);

        // Unmounting the 9-cell grid keeps the shared texture alive while sibling remains mounted.
        await grid.unmount();
        expect(skiaCounters.liveTextures).toBe(1);
        expect(skiaCounters.disposedTextures).toBe(0);

        // Unmounting the last consumer disposes the shared Skia texture immediately (0 B retained).
        await sibling.unmount();
        expect(skiaCounters.liveTextures).toBe(0);
        expect(skiaCounters.disposedTextures).toBe(1);
    });

    it('disposes late in-flight Skia decodes after unmount and retries after transient decode failure', async () => {
        const { PetSprite } = await import('./PetSprite.native');
        const frame = { row: 0, frame: 0, cellWidth: 192, cellHeight: 208, state: 'idle' as const };

        // 1. Unmount while decode is still in flight -> decoded SkImage must be disposed on settle.
        let resolveLate!: (value: { uri: string; dispose: () => void }) => void;
        skiaCounters.deferredFromUri = {
            promise: new Promise((resolve) => { resolveLate = resolve; }),
            resolve: (v) => resolveLate(v),
        };
        const transient = await renderScreen(<PetSprite frame={frame} spritesheetSource="late.webp" />);
        await transient.unmount();
        await act(async () => {
            resolveLate({
                uri: 'late.webp',
                dispose: () => { skiaCounters.disposedDataCount += 1; },
            });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(skiaCounters.liveTextures).toBe(0);
        expect(skiaCounters.disposedTextures).toBe(1);
        expect(skiaCounters.disposedDataCount).toBe(1);

        // 2. Transient decode failure must not poison future mounts for the same source.
        skiaCounters.reset();
        skiaCounters.failNextFromUri = true;
        const failed = await renderScreen(<PetSprite frame={frame} spritesheetSource="retry.webp" />);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        await failed.unmount();
        expect(skiaCounters.liveTextures).toBe(0);

        const recovered = await renderScreen(<PetSprite frame={frame} spritesheetSource="retry.webp" />);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(recovered.root.findByType('SkiaImage' as never).props.image).toBeTruthy();
        expect(skiaCounters.liveTextures).toBe(1);
        await recovered.unmount();
        expect(skiaCounters.liveTextures).toBe(0);
    });

    it('retires Android HostedWebArtifactView cleanly on window detach, reloads on reattach, and adds no registry count cap', () => {
        const moduleRoot = join(process.cwd(), 'modules/happier-hosted-web-frame');
        const androidView = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hostedwebframe/HostedWebArtifactView.kt'),
            'utf8',
        );
        const inlineRegistry = readFileSync(
            join(moduleRoot, 'android/src/main/java/dev/happier/hostedwebframe/HostedInlineDocumentRegistry.kt'),
            'utf8',
        );

        expect(androidView).toContain('override fun onDetachedFromWindow()');
        expect(androidView).toContain('override fun onAttachedToWindow()');

        const detachStart = androidView.indexOf('override fun onDetachedFromWindow()');
        const attachStart = androidView.indexOf('override fun onAttachedToWindow()');
        const detachBody = androidView.slice(detachStart, attachStart);
        expect(detachBody).toContain('super.onDetachedFromWindow()');
        expect(detachBody).toContain('clearCurrentFrameState()');

        const attachBody = androidView.slice(attachStart, attachStart + 260);
        expect(attachBody).toContain('super.onAttachedToWindow()');
        expect(attachBody).toContain('loadIfReady()');

        const clearBody = androidView.slice(
            androidView.indexOf('private fun clearCurrentFrameState(skipNavigation: Boolean = false)'),
            androidView.indexOf('private fun destroyUnloadedWebView('),
        );
        expect(clearBody).toContain('currentWebView.webViewClient = WebViewClient()');
        expect(clearBody).toContain('WebViewCompat.removeWebMessageListener(currentWebView, BRIDGE_INTERFACE_NAME)');
        expect(clearBody).toContain('documentStartScript?.remove()');
        expect(clearBody).toContain('removeView(currentWebView)');
        expect(clearBody).toContain('currentWebView.destroy()');
        expect(clearBody).toContain('deleteRetiredProfile(profileName)');

        // P03 guardrail: zero count caps on HostedInlineDocumentRegistry.
        expect(inlineRegistry).not.toMatch(/MAX_|maxEntries|maxDocuments|evict|Lru/i);
    });

    it('keeps restored native attachment drafts as disk URIs with 0 payload bytes read and 0 base64 preview amplification', async () => {
        const secureValues = new Map<string, string>();
        const removeSecure = installOptionalNativeModuleForTests('ExpoSecureStore', {
            getValueWithKeyAsync: async (key: string) => secureValues.get(key) ?? null,
            setValueWithKeyAsync: async (value: string, key: string) => { secureValues.set(key, value); },
            deleteValueWithKeyAsync: async (key: string) => { secureValues.delete(key); },
        });
        try {
            const { Platform } = await import('react-native');
            vi.spyOn(Platform, 'OS', 'get').mockReturnValue('ios');
            const base64Mod = await import('@/encryption/base64');
            const encodeSpy = vi.spyOn(base64Mod, 'encodeBase64');

            const uri = 'file:///var/mobile/photos/camera-12mp.jpg';
            const fileSizeBytes = 10 * 1024 * 1024; // 10 MiB photo on disk
            nativeFsState.files.set(uri, { size: fileSizeBytes });

            const scope = { serverId: 'w55c-home', accountId: 'w55c-acct' };
            const draft: AttachmentDraft = {
                id: 'native-photo-1',
                status: 'pending',
                source: {
                    kind: 'native',
                    uri,
                    name: 'camera-12mp.jpg',
                    mimeType: 'image/jpeg',
                    sizeBytes: fileSizeBytes,
                },
            };

            const persistence = await import('@/components/sessions/attachments/attachmentDraftPersistence');
            await persistence.writeAttachmentDraftRecord('w55c-native-uri-draft', scope, [draft]);
            persistence.releaseAttachmentDraftRecordProjection('w55c-native-uri-draft', scope);
            encodeSpy.mockClear();

            const restored = await persistence.readAttachmentDraftRecord('w55c-native-uri-draft', scope);
            expect(restored).toHaveLength(1);
            expect(restored[0]).toMatchObject({
                id: 'native-photo-1',
                status: 'pending',
                source: {
                    kind: 'native',
                    uri,
                    name: 'camera-12mp.jpg',
                    mimeType: 'image/jpeg',
                    sizeBytes: fileSizeBytes,
                },
            });

            // Core H6 cost contract: 0 payload bytes read from disk, 0 base64 data: URI encoding.
            expect(nativeFsState.readBytesCalls).toBe(0);
            expect(nativeFsState.readBytesTotal).toBe(0);
            expect(nativeFsState.openCalls).toBe(1);
            expect(nativeFsState.closeCalls).toBe(1);
            const payloadBase64Calls = encodeSpy.mock.calls.filter(([bytes]) => bytes.byteLength > 1024);
            expect(payloadBase64Calls).toHaveLength(0);

            // Preview presentation still consumes the disk URI directly.
            const { projectAttachmentDraftToAgentInputAttachment } = await import(
                '@/components/sessions/attachments/attachmentDraftPresentation'
            );
            const projected = projectAttachmentDraftToAgentInputAttachment(restored[0]!);
            expect(projected.preview).toEqual({ kind: 'image', uri, mimeType: 'image/jpeg' });

            // Missing backing file still reports attachment_source_missing cleanly.
            nativeFsState.files.delete(uri);
            persistence.releaseAttachmentDraftRecordProjection('w55c-native-uri-draft', scope);
            const missing = await persistence.readAttachmentDraftRecord('w55c-native-uri-draft', scope);
            expect(missing[0]).toMatchObject({
                id: 'native-photo-1',
                status: 'error',
                errorCode: 'attachment_source_missing',
            });

            // Cleanup persisted records.
            await persistence.writeAttachmentDraftRecord('w55c-native-uri-draft', scope, []);
        } finally {
            removeSecure();
        }
    });
});
