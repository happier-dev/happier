import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkspaceFileDownloadHarness } from '@/dev/testkit/harness/workspaceFileDownloadHarness';

const fs = vi.hoisted(async () => {
    const { createExpoFileSystemFileMock } = await import('@/dev/testkit/mocks/expoFileSystem');
    return createExpoFileSystemFileMock();
});
const actions = vi.hoisted(() => ({ saveFile: vi.fn(), openFile: vi.fn(), shareFile: vi.fn(), iosShare: vi.fn(), iosAvailable: vi.fn() }));
vi.mock('expo-file-system', async () => (await fs).module);
vi.mock('expo-modules-core', async importOriginal => ({
    ...await importOriginal<typeof import('expo-modules-core')>(),
    requireOptionalNativeModule: (name: string) => name === 'HappierFileActions' ? actions : null,
}));
vi.mock('expo-sharing', () => ({ isAvailableAsync: actions.iosAvailable, shareAsync: actions.iosShare }));
// iOS hands the cache file to the system Share sheet; RN's Share is that OS boundary.
vi.mock('react-native', async importOriginal => ({
    ...await importOriginal<typeof import('react-native')>(),
    Share: {
        sharedAction: 'sharedAction',
        dismissedAction: 'dismissedAction',
        share: async ({ url }: { url: string }) => {
            await actions.iosShare(url);
            return { action: 'sharedAction' };
        },
    },
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: key => key });
});

import { useWorkspaceFileTransfers } from '@/hooks/workspaces/transfers/useWorkspaceFileTransfers';

describe('workspace file native download actions through the prepared carrier', () => {
    const previousPlatform = Platform.OS;
    let harness: Awaited<ReturnType<typeof createWorkspaceFileDownloadHarness>>;
    beforeEach(async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
        vi.clearAllMocks();
        (await fs).files.clear();
        actions.saveFile.mockResolvedValue({ canceled: false });
        actions.openFile.mockResolvedValue(undefined);
        actions.shareFile.mockResolvedValue(undefined);
        actions.iosShare.mockResolvedValue(undefined);
        actions.iosAvailable.mockReset().mockResolvedValue(true);
        harness = await createWorkspaceFileDownloadHarness({ name: 'recording.mp4' });
    });
    afterEach(async () => {
        standardCleanup();
        await harness?.reset();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: previousPlatform });
    });
    async function renderTransfers() {
        let api: ReturnType<typeof useWorkspaceFileTransfers> | undefined;
        function Test() { api = useWorkspaceFileTransfers({ workspaceScope: harness.scope }); return null; }
        const screen = await renderScreen(<Test />);
        if (!api) throw new Error('Expected transfer hook');
        return { screen, api: () => api! };
    }


    it('removes the native sink when real encrypted bytes fail manifest verification before OS handoff', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const corruptBytes = new Uint8Array([1, 2, 4]);
        await harness.reset();
        harness = await createWorkspaceFileDownloadHarness({ name: 'recording.mp4', servedDownloadBytes: corruptBytes });
        const transfers = await renderTransfers();
        await act(async () => {
            await expect(transfers.api().startDownload({ path: 'recording.mp4', asZip: false }))
                .resolves.toEqual({ ok: false, error: 'Direct export file manifest mismatch' });
        });
        expect((await fs).writes).toHaveBeenCalledWith(expect.any(String), corruptBytes);
        expect(actions.iosShare).not.toHaveBeenCalled();
        expect(actions.saveFile).not.toHaveBeenCalled();
        expect((await fs).files.size).toBe(0);
    });

    it.each(['save', 'open', 'share'] as const)('reports the completed native %s result after app cancellation during handoff', async action => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const nativeAction = action === 'save' ? actions.saveFile : action === 'open' ? actions.openFile : actions.shareFile;
        nativeAction.mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            return { canceled: false };
        });
        const transfers = await renderTransfers();
        let pending: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startDownload']> | undefined;
        await act(async () => {
            pending = transfers.api().startDownload({ path: 'recording.mp4', asZip: false, action });
            await entered.promise;
        });
        const handoffState = transfers.api().downloadState;
        expect([...((await fs).files.values())]).toEqual([[1, 2, 3]]);
        await act(async () => {
            transfers.api().cancelDownload();
            release.resolve();
            await expect(pending).resolves.toEqual({ ok: true });
        });
        expect(handoffState).toMatchObject({ status: 'downloading', cancelable: false });
        // Android says when a save ended, but nothing about the app that was chosen, or that none was.
        expect(transfers.api().downloadState).toMatchObject({ status: 'done', completion: action === 'save' ? 'confirmed' : 'unobservable' });
        if (action === 'save') expect((await fs).files.size).toBe(0);
        else expect([...((await fs).files.values())]).toEqual([[1, 2, 3]]);
    });

    it.each(['success', 'failure', 'canceled'] as const)('reports the native save %s result after its file surface unmounts', async outcome => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        actions.saveFile.mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            if (outcome === 'failure') throw new Error('Document copy failed');
            return { canceled: outcome === 'canceled' };
        });
        const transfers = await renderTransfers();
        let pending: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startDownload']> | undefined;
        await act(async () => {
            pending = transfers.api().startDownload({ path: 'recording.mp4', asZip: false });
            await entered.promise;
        });
        await transfers.screen.unmount();
        release.resolve();
        const expected = outcome === 'success' ? { ok: true }
            : outcome === 'failure' ? { ok: false, error: 'Document copy failed' }
            : { ok: false, error: 'Download canceled', canceled: true };
        await expect(pending).resolves.toEqual(expected);
        expect((await fs).files.size).toBe(0);
    });

    it('reports preparation as busy before a native destination is allocated', async () => {
        const transfers = await renderTransfers();
        const preparation = harness.deferNextDownloadPreparation();
        let result: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startDownload']> | undefined;
        try {
            await act(async () => { result = transfers.api().startDownload({ path: 'recording.mp4', asZip: false }); await preparation.entered; });
            expect(transfers.api().downloadState.status).toBe('downloading');
            expect((await fs).files.size).toBe(0);
        } finally {
            await act(async () => { preparation.release(); await expect(result).resolves.toEqual({ ok: true }); });
        }
    });

    it('saves by default using the original display name and deletes only its completed cache file', async () => {
        const transfers = await renderTransfers();
        await act(async () => { expect(await transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).toEqual({ ok: true }); });
        expect(actions.saveFile).toHaveBeenCalledWith(expect.stringMatching(/^file:\/\/\/cache\/happier-downloads\/.*\.mp4$/), 'recording.mp4');
        expect((await fs).files.size).toBe(0);
        expect(transfers.api().downloadState.status).toBe('done');
    });

    it('keeps the successful save receipt when Android cache removal fails', async () => {
        (await fs).deleteFile.mockImplementationOnce(() => { throw new Error('Cache deletion failed'); });
        const transfers = await renderTransfers();
        await act(async () => {
            await expect(transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).resolves.toEqual({ ok: true });
        });
        expect(actions.saveFile).toHaveBeenCalledOnce();
        expect(transfers.api().downloadState).toMatchObject({ status: 'done', completion: 'confirmed' });
    });

    it.each(['open', 'share'] as const)('offers %s through the native action and retains the readable granted cache file', async action => {
        const transfers = await renderTransfers();
        await act(async () => { expect(await transfers.api().startDownload({ path: 'recording.mp4', asZip: false, action })).toEqual({ ok: true }); });
        const selected = action === 'open' ? actions.openFile : actions.shareFile;
        expect(selected).toHaveBeenCalledWith(expect.any(String), 'recording.mp4');
        expect([...((await fs).files.values())]).toEqual([[1, 2, 3]]);
        expect(actions.saveFile).not.toHaveBeenCalled();
    });

    it('treats a dismissed document picker as cancellation and releases its cache', async () => {
        actions.saveFile.mockResolvedValue({ canceled: true });
        const transfers = await renderTransfers();
        await act(async () => { expect(await transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).toMatchObject({ ok: false, canceled: true }); });
        expect(transfers.api().downloadState.status).toBe('canceled');
        expect((await fs).files.size).toBe(0);
    });

    it('allows the next download after canceled-picker cache cleanup rejects', async () => {
        actions.saveFile.mockResolvedValueOnce({ canceled: true });
        (await fs).deleteFile.mockImplementationOnce(() => { throw new Error('Cache deletion failed'); });
        const transfers = await renderTransfers();
        await act(async () => {
            await expect(transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).resolves.toMatchObject({ ok: false, canceled: true });
        });
        expect(transfers.api().downloadState).toEqual({ status: 'canceled' });
        await act(async () => {
            expect(await transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).toEqual({ ok: true });
        });
        expect(actions.saveFile).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['cancel', 'success'], ['cancel', 'failure'], ['unmount', 'success'], ['unmount', 'failure'],
    ] as const)('reports the iOS share result after %s during a pending %s handoff', async (interruption, outcome) => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        actions.iosShare.mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            if (outcome === 'failure') throw new Error('Share sheet failed');
        });
        const transfers = await renderTransfers();
        let pending: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startDownload']> | undefined;
        await act(async () => {
            pending = transfers.api().startDownload({ path: 'recording.mp4', asZip: false });
            await entered.promise;
        });
        const handoffState = transfers.api().downloadState;
        const uri = actions.iosShare.mock.calls[0]?.[0];
        expect((await fs).files.get(uri)).toEqual([1, 2, 3]);
        if (interruption === 'unmount') await transfers.screen.unmount();
        await act(async () => {
            if (interruption === 'cancel') transfers.api().cancelDownload();
            release.resolve();
            await expect(pending).resolves.toEqual(outcome === 'success' ? { ok: true } : { ok: false, error: 'Share sheet failed' });
        });
        expect(handoffState).toMatchObject({ status: 'downloading', cancelable: false });
        expect((await fs).files.size).toBe(0);
    });

    it.each(['cancel', 'unmount'] as const)('stops before iOS handoff after %s while availability is pending', async interruption => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        actions.iosAvailable.mockImplementationOnce(async () => {
            entered.resolve();
            await release.promise;
            return true;
        });
        const transfers = await renderTransfers();
        let pending: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startDownload']> | undefined;
        await act(async () => {
            pending = transfers.api().startDownload({ path: 'recording.mp4', asZip: false });
            await entered.promise;
        });
        if (interruption === 'unmount') await transfers.screen.unmount();
        await act(async () => {
            if (interruption === 'cancel') transfers.api().cancelDownload();
            release.resolve();
            await expect(pending).resolves.toMatchObject({ ok: false, canceled: true });
        });
        expect(actions.iosShare).not.toHaveBeenCalled();
        expect((await fs).files.size).toBe(0);
    });

    it('reports an iOS sharing rejection and releases its cache', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        actions.iosShare.mockRejectedValueOnce(new Error('Share sheet failed'));
        const transfers = await renderTransfers();
        await act(async () => {
            expect(await transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).toMatchObject({ ok: false });
        });
        expect(transfers.api().downloadState.status).toBe('error');
        expect((await fs).files.size).toBe(0);
    });

    it('reports a native save failure and releases its cache', async () => {
        actions.saveFile.mockRejectedValue(new Error('Document write failed'));
        const transfers = await renderTransfers();
        await act(async () => { expect(await transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).toEqual({ ok: false, error: 'Document write failed' }); });
        expect(transfers.api().downloadState).toEqual({ status: 'error', error: 'Document write failed', reason: 'other' });
        expect((await fs).files.size).toBe(0);
    });

    it('keeps the iOS share flow and releases its temporary cache', async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const transfers = await renderTransfers();
        await act(async () => { expect(await transfers.api().startDownload({ path: 'recording.mp4', asZip: false })).toEqual({ ok: true }); });
        expect(actions.iosShare).toHaveBeenCalledWith(expect.stringMatching(/\.mp4$/));
        expect(transfers.api().downloadState).toMatchObject({ status: 'done', completion: 'confirmed' });
        expect(actions.saveFile).not.toHaveBeenCalled();
        expect((await fs).files.size).toBe(0);
    });

    it('does not perform an OS action when a pending encrypted read settles after cancel', async () => {
        const deferred = harness.deferNextChunk();
        const transfers = await renderTransfers();
        let result: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startDownload']> | undefined;
        await act(async () => { result = transfers.api().startDownload({ path: 'recording.mp4', asZip: false }); await deferred.entered; });
        await act(async () => {
            transfers.api().cancelDownload(); deferred.release();
            await expect(result).resolves.toMatchObject({ ok: false, canceled: true });
        });
        expect(actions.saveFile).not.toHaveBeenCalled();
        expect((await fs).files.size).toBe(0);
    });
});
