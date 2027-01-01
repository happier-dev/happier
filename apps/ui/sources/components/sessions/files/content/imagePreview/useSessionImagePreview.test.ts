import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';

import { act } from 'react-test-renderer';
import { createSessionFixture, createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { getActiveServerId, removeServerProfile, setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';

import { useSessionImagePreview } from './useSessionImagePreview';

const sessionReadFile = vi.hoisted(() => vi.fn());
const downloadDaemonSessionFileToDestination = vi.hoisted(() => vi.fn());
const createObjectURL = vi.hoisted(() => vi.fn(() => 'blob:happier-preview-1'));
const revokeObjectURL = vi.hoisted(() => vi.fn<(url: string) => void>());
const socket = vi.hoisted(() => ({ lastConnectedAt: 1 }));
const scopedReachability = vi.hoisted(() => ({
    states: new Map<string, { lastConnectedAt: number }>(),
    listeners: new Map<string, () => void>(),
}));
const settings = vi.hoisted(() => ({ maxEntries: 32, maxPreviewBytes: 3 * 1024 * 1024 }));
const originalPlatformOS = Platform.OS;

vi.mock('@/sync/ops', () => ({
    sessionReadFile,
}));

vi.mock('@/sync/domains/transfers/runtime/bulkTransferPipeline', () => ({
    downloadDaemonSessionFileToDestination,
}));

vi.mock('@/sync/domains/state/storage', () => ({
    useSetting: (key: string) => {
        if (key === 'filesImagePreviewCacheMaxEntries') return settings.maxEntries;
        if (key === 'filesImagePreviewCacheMaxTotalBytes') return 128 * 1024 * 1024;
        if (key === 'filesImagePreviewMaxBytes') return settings.maxPreviewBytes;
        return null;
    },
    useActiveServerAccountScope: () => null,
    useSocketLastConnectedAt: (enabled = true) => enabled ? socket.lastConnectedAt : null,
}));

vi.mock('@/sync/runtime/connectivity/serverReachabilitySupervisorPool', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool')>(),
    peekServerReachabilityState: (url: string) => scopedReachability.states.get(url) ?? null,
    subscribeServerReachabilityState: (url: string, listener: () => void) => {
        scopedReachability.listeners.set(url, listener);
        return () => scopedReachability.listeners.delete(url);
    },
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

type DownloadMockParams = Readonly<{
    destination: Readonly<{
        writeBytes: (bytes: Uint8Array) => Promise<void>;
        close: () => Promise<void>;
    }>;
    onInit?: ((init: Readonly<{ name: string; sizeBytes: number }>) => Promise<void | Readonly<{ success: false; error: string }>>) | null;
}>;

const CUT_OFF = { ok: false, error: 'socket has been disconnected' } as const;

async function completeDownload(params: DownloadMockParams) {
    await params.onInit?.({ name: 'photo.jpg', sizeBytes: 3 });
    await params.destination.writeBytes(new Uint8Array([1, 2, 3]));
    await params.destination.close();
    return { ok: true, name: 'photo.jpg', sizeBytes: 3 };
}

async function renderPhotoPreview(filePath: string, sizeBytes: number | null = 3, sessionId = 'session-1') {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    return await renderHook(() => useSessionImagePreview({
        sessionId, filePath, enabled: true, cacheKey: 'photo-sha', mimeType: 'image/jpeg', sizeBytes,
    }));
}

describe('useSessionImagePreview', () => {
    afterEach(() => {
        sessionReadFile.mockReset();
        downloadDaemonSessionFileToDestination.mockReset();
        createObjectURL.mockClear();
        revokeObjectURL.mockClear();
        socket.lastConnectedAt = 1;
        scopedReachability.states.clear();
        settings.maxEntries = 32;
        settings.maxPreviewBytes = 3 * 1024 * 1024;
        Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
        standardCleanup();
    });

    it('renders an image whose raw file size is within the configured preview byte limit without an inline data URI', async () => {
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
        vi.stubGlobal('Blob', class Blob {
            public readonly chunks: readonly BlobPart[];
            public readonly options: BlobPropertyBag | undefined;
            constructor(chunks: readonly BlobPart[], options?: BlobPropertyBag) {
                this.chunks = chunks;
                this.options = options;
            }
        });
        sessionReadFile.mockResolvedValue({
            success: true,
            content: 'A'.repeat(2_000_000),
        });
        downloadDaemonSessionFileToDestination.mockImplementation(async (params: DownloadMockParams) => {
            const initResult = await params.onInit?.({ name: 'image.png', sizeBytes: 2_700_000 });
            if (initResult?.success === false) return { ok: false, error: initResult.error };
            await params.destination.writeBytes(new Uint8Array([1, 2, 3]));
            await params.destination.close();
            return { ok: true, name: 'image.png', sizeBytes: 2_700_000 };
        });

        let revision = 'sha-1';
        const hook = await renderHook(() => useSessionImagePreview({
            sessionId: 'session-1',
            filePath: '.happier/uploads/generated/message/image.png',
            enabled: true,
            cacheKey: revision,
            mimeType: 'image/png',
            sizeBytes: 2_700_000,
        }));

        await vi.waitFor(() => {
            expect(hook.getCurrent().status).toBe('loaded');
        });

        expect(hook.getCurrent()).toMatchObject({
            status: 'loaded',
            uri: 'blob:happier-preview-1',
        });
        expect(sessionReadFile).not.toHaveBeenCalled();
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(1);
        expect(createObjectURL).toHaveBeenCalledTimes(1);

        revision = 'sha-2';
        createObjectURL.mockReturnValueOnce('blob:happier-preview-2');
        await hook.rerender();
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:happier-preview-2' }));
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(2);
    });

    it('loads a cut-off picture once the app has reconnected, still reporting the failure until it arrives', async () => {
        downloadDaemonSessionFileToDestination.mockResolvedValueOnce(CUT_OFF);
        const hook = await renderPhotoPreview('reconnected.jpg');
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error'));
        await hook.rerender();
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(1);

        const secondDownload = createDeferred<void>();
        downloadDaemonSessionFileToDestination.mockImplementationOnce(async (params: DownloadMockParams) => {
            await secondDownload.promise;
            return await completeDownload(params);
        });
        socket.lastConnectedAt = 2;
        await hook.rerender();
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(2);
        expect(hook.getCurrent().status).toBe('error');

        await act(async () => { secondDownload.resolve(); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));

        socket.lastConnectedAt = 3;
        await hook.rerender();
        expect(hook.getCurrent().status).toBe('loaded');
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(2);
    });

    it('keeps loading when a download broken by a lost connection only reports it after the reconnect', async () => {
        const firstDownload = createDeferred<typeof CUT_OFF>();
        downloadDaemonSessionFileToDestination.mockImplementationOnce(async () => await firstDownload.promise);
        const secondDownload = createDeferred<void>();
        downloadDaemonSessionFileToDestination.mockImplementationOnce(async (params: DownloadMockParams) => {
            await secondDownload.promise;
            return await completeDownload(params);
        });
        const hook = await renderPhotoPreview('late-failure.jpg');

        socket.lastConnectedAt = 2;
        await hook.rerender();
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(1);

        await act(async () => { firstDownload.resolve(CUT_OFF); });
        await vi.waitFor(() => expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(2));
        expect(hook.getCurrent().status).toBe('loading');

        await act(async () => { secondDownload.resolve(); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
    });

    it('remembers a failed download for remounts only while the same connection lasts', async () => {
        downloadDaemonSessionFileToDestination.mockResolvedValueOnce(CUT_OFF);
        const first = await renderPhotoPreview('remounted.jpg');
        await vi.waitFor(() => expect(first.getCurrent().status).toBe('error'));
        await first.unmount();

        const sameConnection = await renderPhotoPreview('remounted.jpg');
        expect(sameConnection.getCurrent().status).toBe('error');
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(1);
        await sameConnection.unmount();

        downloadDaemonSessionFileToDestination.mockImplementationOnce(completeDownload);
        socket.lastConnectedAt = 2;
        const nextConnection = await renderPhotoPreview('remounted.jpg');
        await vi.waitFor(() => expect(nextConnection.getCurrent().status).toBe('loaded'));
    });

    it('shares one reconnect retry and its result between the thumbnail and full-screen preview', async () => {
        const filePath = 'shared-retry.jpg';
        downloadDaemonSessionFileToDestination.mockResolvedValueOnce(CUT_OFF);
        const thumbnail = await renderPhotoPreview(filePath);
        await vi.waitFor(() => expect(thumbnail.getCurrent().status).toBe('error'));
        const fullScreen = await renderPhotoPreview(filePath);
        expect(fullScreen.getCurrent().status).toBe('error');

        const retry = createDeferred<void>();
        downloadDaemonSessionFileToDestination.mockImplementationOnce(async (params: DownloadMockParams) => {
            await retry.promise;
            return await completeDownload(params);
        });
        socket.lastConnectedAt = 2;
        await thumbnail.rerender();
        await fullScreen.rerender();
        createObjectURL.mockReturnValueOnce('blob:first');
        await act(async () => { retry.resolve(); });
        await vi.waitFor(() => expect(thumbnail.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:first' }));
        await vi.waitFor(() => expect(fullScreen.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:first' }));
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(2);
        expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:first');
    });

    it('retries a non-active Home preview only when its own Home recovers', async () => {
        const previousServer = getActiveServerId();
        const active = upsertServerProfile({ serverUrl: 'https://preview-active.example.test' });
        const owner = upsertServerProfile({ serverUrl: 'https://preview-owner.example.test' });
        setActiveServerId(active.id);
        const sessionId = 'scoped-preview-session';
        storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId: owner.id })]);
        scopedReachability.states.set(owner.serverUrl, { lastConnectedAt: 1 });
        downloadDaemonSessionFileToDestination.mockResolvedValueOnce(CUT_OFF);
        try {
            const hook = await renderPhotoPreview('scoped.jpg', 3, sessionId);
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error'));

            socket.lastConnectedAt = 2;
            await hook.rerender();
            expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledOnce();

            downloadDaemonSessionFileToDestination.mockImplementationOnce(completeDownload);
            await act(async () => {
                scopedReachability.states.set(owner.serverUrl, { lastConnectedAt: 2 });
                scopedReachability.listeners.get(owner.serverUrl)?.();
            });
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
            expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(2);
            await hook.unmount();
        } finally {
            if (previousServer) setActiveServerId(previousServer);
            removeServerProfile(owner.id);
            removeServerProfile(active.id);
        }
    });

    it('keeps the displayed image alive when retaining previews after unmount is disabled', async () => {
        settings.maxEntries = 0;
        createObjectURL.mockReturnValueOnce('blob:only-while-open');
        downloadDaemonSessionFileToDestination.mockImplementationOnce(completeDownload);
        const hook = await renderPhotoPreview('not-retained.jpg');
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:only-while-open' }));
        expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:only-while-open');

        await hook.unmount();
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:only-while-open');
    });

    it('tries a previously rejected image when the preview budget increases', async () => {
        downloadDaemonSessionFileToDestination.mockImplementation(async (params: DownloadMockParams) => {
            const init = await params.onInit?.({ name: 'within-new-budget.jpg', sizeBytes: 4 * 1024 * 1024 });
            return init?.success === false ? { ok: false, error: init.error } : await completeDownload(params);
        });
        const hook = await renderPhotoPreview('within-new-budget.jpg', null);
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error'));

        settings.maxPreviewBytes = 5 * 1024 * 1024;
        await hook.rerender();
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
    });

    it('keeps a loaded image across budget changes when its actual size still fits', async () => {
        createObjectURL.mockReturnValueOnce('blob:loaded-before-budget-change');
        downloadDaemonSessionFileToDestination.mockImplementationOnce(completeDownload);
        const hook = await renderPhotoPreview('budget-change.jpg', null);
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:loaded-before-budget-change' }));

        downloadDaemonSessionFileToDestination.mockResolvedValue(CUT_OFF);
        settings.maxPreviewBytes *= 2;
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:loaded-before-budget-change' });
        expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:loaded-before-budget-change');

        settings.maxPreviewBytes = 2;
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ status: 'error', error: 'files.imagePreviewTooLarge' });

        settings.maxPreviewBytes = 3;
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:loaded-before-budget-change' });
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledOnce();
    });

    it('shows progress for another picture opened at the moment the failed one is read again', async () => {
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
        downloadDaemonSessionFileToDestination.mockResolvedValueOnce(CUT_OFF);
        const nextPicture = createDeferred<void>();
        downloadDaemonSessionFileToDestination.mockImplementation(async (params: DownloadMockParams & Readonly<{ request: { path: string } }>) => {
            if (params.request.path !== 'swiped-to.jpg') return CUT_OFF;
            await nextPicture.promise;
            return await completeDownload(params);
        });
        const hook = await renderHook(() => {
            const [filePath, setFilePath] = React.useState('swiped-from.jpg');
            const connectedAt = socket.lastConnectedAt;
            const preview = useSessionImagePreview({ sessionId: 's1', filePath, enabled: true, cacheKey: 'swipe', sizeBytes: 3 });
            React.useEffect(() => {
                if (connectedAt === 2) setFilePath('swiped-to.jpg');
            }, [connectedAt]);
            return preview;
        });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error'));

        socket.lastConnectedAt = 2;
        await hook.rerender();
        expect(hook.getCurrent()).toEqual({ status: 'loading', uri: null, error: null });

        await act(async () => { nextPicture.resolve(); });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
    });

    it('does not ask again for a picture that turned out to be over the size limit', async () => {
        downloadDaemonSessionFileToDestination.mockImplementation(async (params: DownloadMockParams) => {
            const admitted = await params.onInit?.({ name: 'huge.jpg', sizeBytes: 4 * 1024 * 1024 });
            return admitted?.success === false ? { ok: false, error: admitted.error } : await completeDownload(params);
        });
        const hook = await renderPhotoPreview('unknown-size.jpg', null);
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error'));

        socket.lastConnectedAt = 2;
        await hook.rerender();
        await hook.unmount();
        const remounted = await renderPhotoPreview('unknown-size.jpg', null);
        expect(remounted.getCurrent().status).toBe('error');
        expect(downloadDaemonSessionFileToDestination).toHaveBeenCalledTimes(1);
    });

    it('does not download a picture over the size limit after a reconnect', async () => {
        const hook = await renderPhotoPreview('huge.jpg', 4 * 1024 * 1024);
        expect(hook.getCurrent()).toMatchObject({ status: 'error', error: 'files.imagePreviewTooLarge' });

        socket.lastConnectedAt = 2;
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ status: 'error', error: 'files.imagePreviewTooLarge' });
        expect(downloadDaemonSessionFileToDestination).not.toHaveBeenCalled();
    });
});
