import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as base64Codec from '@happier-dev/protocol/crypto/base64';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { createDesktopUpdaterStore } from './updates/desktopUpdater';
import { useDesktopUpdater } from './updates/useDesktopUpdater';
import {
    createTauriPluginUiPersistentArtifactStore,
    type TauriArtifactCacheInvoke,
} from '@/sync/domains/plugins/ui/artifactByteCache.tauri';
import type { PluginUiPersistentArtifactIdentity } from '@/sync/domains/plugins/ui/artifactByteCache';

const hostEvents = vi.hoisted(() => ({ handlers: new Map<string, (event: { payload: unknown }) => void>() }));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
        hostEvents.handlers.set(name, handler);
        return () => hostEvents.handlers.delete(name);
    },
}));

const UPDATE_CHECKS_ENV = 'EXPO_PUBLIC_HAPPIER_DESKTOP_UPDATES_ENABLED';
const originalUpdateChecksEnv = process.env[UPDATE_CHECKS_ENV];
const originalDevFlag = (globalThis as { __DEV__?: boolean }).__DEV__;
const globals = globalThis as unknown as Record<string, unknown>;

const identity: PluginUiPersistentArtifactIdentity = Object.freeze({
    accountScope: Object.freeze({ serverId: 'server-a', accountId: 'account-a' }),
    artifactDigest: `sha256:${'a'.repeat(64)}`,
});

const entryBytes = new TextEncoder().encode('<!doctype html><html><body>hosted-entry</body></html>');
const scriptBytes = new TextEncoder().encode('export const ready = true;');
const styleBytes = new TextEncoder().encode('body { color: inherit; }');

function clearDesktopGlobals() {
    hostEvents.handlers.clear();
    for (const key of ['window', '__TAURI_INTERNALS__', '__TAURI__', 'localStorage', 'navigator']) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete globals[key];
    }
    if (originalDevFlag === undefined) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete (globalThis as { __DEV__?: boolean }).__DEV__;
    } else {
        (globalThis as { __DEV__?: boolean }).__DEV__ = originalDevFlag;
    }
}

function installTauriWindow(pathname: string, invoke: (command: string, args?: unknown) => unknown) {
    const windowListeners = new Map<string, () => void>();
    const internals = { invoke };
    globals.__TAURI_INTERNALS__ = internals;
    globals.window = {
        __TAURI_INTERNALS__: internals,
        location: { href: `tauri://localhost${pathname}` },
        addEventListener: (name: string, listener: () => void) => windowListeners.set(name, listener),
        removeEventListener: (name: string) => windowListeners.delete(name),
    };
    return { windowListeners };
}

function buildBinaryReadFrame(
    head: Record<string, unknown>,
    blobs: readonly Uint8Array[],
): ArrayBuffer {
    const headBytes = new TextEncoder().encode(JSON.stringify(head));
    let totalBody = 0;
    for (const blob of blobs) totalBody += blob.byteLength;
    const frame = new Uint8Array(4 + headBytes.byteLength + totalBody);
    new DataView(frame.buffer).setUint32(0, headBytes.byteLength, true);
    frame.set(headBytes, 4);
    let offset = 4 + headBytes.byteLength;
    for (const blob of blobs) {
        frame.set(blob, offset);
        offset += blob.byteLength;
    }
    return frame.buffer;
}

describe('W57-D Tauri Desktop Pass #3 cost contracts', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        clearDesktopGlobals();
        process.env[UPDATE_CHECKS_ENV] = '1';
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        clearDesktopGlobals();
        if (originalUpdateChecksEnv === undefined) delete process.env[UPDATE_CHECKS_ENV];
        else process.env[UPDATE_CHECKS_ENV] = originalUpdateChecksEnv;
    });

    it('artifactByteCache.tauri decodes each JSON-fallback file exactly once (not 2x/3x)', async () => {
        const decodeSpy = vi.spyOn(base64Codec, 'decodeBase64');
        const invoke: TauriArtifactCacheInvoke = async <T>(
            command: string,
            args?: Record<string, unknown>,
        ): Promise<T> => {
            if (command === 'desktop_hosted_artifact_cache_read') {
                const input = args?.input as Record<string, unknown>;
                return {
                    identityKeyHash: input.identityKeyHash,
                    entryRelativePath: 'hosted/index.html',
                    files: [
                        {
                            relativePath: 'hosted/index.html',
                            digest: identity.artifactDigest,
                            byteSize: entryBytes.byteLength,
                            bytesBase64: base64Codec.encodeBase64(entryBytes, 'base64'),
                        },
                        {
                            relativePath: 'hosted/app.js',
                            digest: `sha256:${'b'.repeat(64)}`,
                            byteSize: scriptBytes.byteLength,
                            bytesBase64: base64Codec.encodeBase64(scriptBytes, 'base64'),
                        },
                        {
                            relativePath: 'hosted/app.css',
                            digest: `sha256:${'c'.repeat(64)}`,
                            byteSize: styleBytes.byteLength,
                            bytesBase64: base64Codec.encodeBase64(styleBytes, 'base64'),
                        },
                    ],
                } as unknown as T;
            }
            return undefined as T;
        };

        const store = createTauriPluginUiPersistentArtifactStore({ invoke });
        decodeSpy.mockClear();
        const record = await store.read(identity);

        expect(record).not.toBeNull();
        expect(record?.bytes).toEqual(entryBytes);
        expect(record?.files).toHaveLength(3);
        expect(decodeSpy).toHaveBeenCalledTimes(3);
    });

    it('artifactByteCache.tauri uses zero-Base64 binary IPC framing on Tauri read and write', async () => {
        const encodeSpy = vi.spyOn(base64Codec, 'encodeBase64');
        const decodeSpy = vi.spyOn(base64Codec, 'decodeBase64');
        let capturedWriteArgs: unknown;

        installTauriWindow('/', () => undefined);
        const invoke = (async <T>(command: string, args?: unknown): Promise<T> => {
            if (command === 'desktop_hosted_artifact_cache_read') {
                const input = (args as { input: Record<string, unknown> }).input;
                return buildBinaryReadFrame(
                    {
                        identityKeyHash: input.identityKeyHash,
                        entryRelativePath: 'hosted/index.html',
                        files: [
                            {
                                relativePath: 'hosted/index.html',
                                digest: identity.artifactDigest,
                                byteSize: entryBytes.byteLength,
                            },
                            {
                                relativePath: 'hosted/app.js',
                                digest: `sha256:${'b'.repeat(64)}`,
                                byteSize: scriptBytes.byteLength,
                            },
                            {
                                relativePath: 'hosted/app.css',
                                digest: `sha256:${'c'.repeat(64)}`,
                                byteSize: styleBytes.byteLength,
                            },
                        ],
                    },
                    [entryBytes, scriptBytes, styleBytes],
                ) as unknown as T;
            }
            if (command === 'desktop_hosted_artifact_cache_write') {
                capturedWriteArgs = args;
                return 'persisted' as unknown as T;
            }
            return undefined as T;
        }) as unknown as TauriArtifactCacheInvoke;

        const store = createTauriPluginUiPersistentArtifactStore({ invoke });
        const record = await store.read(identity);
        expect(record).not.toBeNull();
        expect(record?.bytes).toEqual(entryBytes);
        expect(record?.files.map((f) => f.bytes)).toEqual([entryBytes, scriptBytes, styleBytes]);
        expect(decodeSpy).toHaveBeenCalledTimes(0);

        const disposition = await store.write(record!);
        expect(disposition).toBe('persisted');
        expect(encodeSpy).toHaveBeenCalledTimes(0);
        expect(capturedWriteArgs).toBeInstanceOf(Uint8Array);
        const frame = capturedWriteArgs as Uint8Array;
        const headLen = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0, true);
        const head = JSON.parse(new TextDecoder().decode(frame.subarray(4, 4 + headLen))) as {
            entryRelativePath: string;
            files: Array<{ relativePath: string; byteSize: number; bytesBase64?: unknown }>;
        };
        expect(head.entryRelativePath).toBe('hosted/index.html');
        expect(head.files.every((f) => f.bytesBase64 === undefined)).toBe(true);
        const rawBody = frame.subarray(4 + headLen);
        expect(rawBody.byteLength).toBe(entryBytes.byteLength + scriptBytes.byteLength + styleBytes.byteLength);
    });

    it('desktopUpdater skips update checks and focus listeners in all non-primary desktop windows', async () => {
        const nonPrimaryRoutes = [
            '/desktop/activity-overlay',
            '/desktop/pet-overlay',
            '/desktop/capture',
            '/desktop/capture-selection',
            '/desktop/opening',
            '/desktop/app-window',
            '/desktop/window',
        ];

        for (const route of nonPrimaryRoutes) {
            clearDesktopGlobals();
            const invoke = vi.fn(async () => ({ version: '2.0.0', currentVersion: '1.0.0' }));
            const { windowListeners } = installTauriWindow(route, invoke);
            const store = createDesktopUpdaterStore();
            const hook = await renderHook(() => useDesktopUpdater(store));
            await act(async () => {
                for (let i = 0; i < 4; i += 1) await Promise.resolve();
            });
            await flushHookEffects();
            expect(invoke, `route ${route} must not invoke desktop_fetch_update`).toHaveBeenCalledTimes(0);
            expect(windowListeners.has('focus'), `route ${route} must not register focus listener`).toBe(false);
            expect(hook.getCurrent()?.phase).toBe('idle');
            standardCleanup();
        }

        // Primary window still owns the single updater check and focus re-check listener.
        clearDesktopGlobals();
        const primaryInvoke = vi.fn(async () => ({ version: '2.0.0', currentVersion: '1.0.0' }));
        const { windowListeners } = installTauriWindow('/', primaryInvoke);
        const primaryStore = createDesktopUpdaterStore();
        const primaryHook = await renderHook(() => useDesktopUpdater(primaryStore));
        await act(async () => {
            for (let i = 0; i < 4; i += 1) await Promise.resolve();
        });
        await flushHookEffects();
        expect(primaryInvoke).toHaveBeenCalledTimes(1);
        expect(windowListeners.has('focus')).toBe(true);
        expect(primaryHook.getCurrent()?.phase).toBe('available');
    });
});
