import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ComputerRecordingCapturePreparedV1Schema } from '@happier-dev/protocol/computer/recording';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceFileDownloadHarness } from '@/dev/testkit/harness/workspaceFileDownloadHarness';
import { createBufferedTransferDestination } from '../carriers/createBufferedTransferDestination';
import { downloadComputerRecording, downloadComputerRecordingToDestination } from '../families/computerRecordingTransfers';
import { downloadDaemonWorkspaceFileToDestination } from '../families/workspaceFileTransfers';

describe('prepared file download destination failures', () => {
    const previousPlatform = Platform.OS;
    let harness: Awaited<ReturnType<typeof createWorkspaceFileDownloadHarness>>;
    beforeEach(async () => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        harness = await createWorkspaceFileDownloadHarness({ host: 'desktop' });
    });
    afterEach(async () => {
        await harness?.reset();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: previousPlatform });
        vi.unstubAllGlobals();
    });

    it.each([
        { reason: 'Voice size', available: true, code: 'attachment_too_large' },
        { reason: 'Play route', available: false, code: 'machine_carrier_unavailable' },
    ])('releases a prepared Computer recording refused at $reason admission', async ({ available, code }) => {
        await harness.reset();
        harness = await createWorkspaceFileDownloadHarness({ host: 'desktop', recordingTransferAvailable: available });
        const { prepared } = harness.prepareDownloadReceipt('recording');
        const capture = ComputerRecordingCapturePreparedV1Schema.parse({
            ok: true, status: 'capturePrepared', mimeType: 'video/mp4', prepared,
        });

        const input = {
            machineId: harness.scope.machineId,
            accountLifetime: { scope: harness.accountScope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            capture, signal: new AbortController().signal,
        };
        const refused = available
            ? downloadComputerRecording({ ...input, maxBytes: prepared.sizeBytes - 1 })
            : downloadComputerRecordingToDestination({ ...input,
                destination: createBufferedTransferDestination(prepared.sizeBytes).destination });
        await expect(refused).resolves.toMatchObject({ ok: false, errorCode: code });
        expect(harness.rpcRequests.filter(({ method }) => method === RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE))
            .toEqual([{ machineId: harness.scope.machineId, method: RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
                payload: { transferId: prepared.transferId } }]);
        expect(harness.nativeTunnelStarts).toHaveLength(0);
    });

    it('removes a destination whose close rejects and preserves the original error', async () => {
        const original = new Error('Disk close failed');
        const bytes: number[] = [];
        let allocated = true;
        const result = downloadDaemonWorkspaceFileToDestination({
            ...harness.scope, request: { path: 'clip.mp4', asZip: false },
            destination: {
                writeBytes: async chunk => { bytes.push(...chunk); },
                close: async () => { throw original; },
                cleanup: async () => { allocated = false; bytes.length = 0; },
            },
        });
        await expect(result).rejects.toBe(original);
        expect(allocated).toBe(false);
        expect(bytes).toEqual([]);
        expect(harness.nativeTunnelStarts).toHaveLength(1);
        expect(harness.nativeTunnelStops).toEqual(['workspace-download-lease-1']);
    });

    it('retains the download error when destination cleanup also rejects', async () => {
        const original = new Error('Disk close failed');
        const cleanup = new Error('File deletion failed');
        const result = downloadDaemonWorkspaceFileToDestination({
            ...harness.scope, request: { path: 'clip.mp4', asZip: false },
            destination: {
                writeBytes: async () => {},
                close: async () => { throw original; },
                cleanup: async () => { throw cleanup; },
            },
        });
        await expect(result).rejects.toMatchObject({ errors: [original, cleanup] });
        await expect(result).rejects.toThrow(/Disk close failed.*File deletion failed/);
        expect(harness.nativeTunnelStarts).toHaveLength(1);
        expect(harness.nativeTunnelStops).toEqual(['workspace-download-lease-1']);
    });
    it('retains initialization failure when removing its destination also rejects', async () => {
        const cleanup = new Error('File deletion failed');
        const result = downloadDaemonWorkspaceFileToDestination({
            ...harness.scope, request: { path: 'clip.mp4', asZip: false },
            onInit: async () => ({ success: false, error: 'Destination initialization failed' }),
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => { throw cleanup; } },
        });
        await expect(result).rejects.toThrow(/Destination initialization failed.*File deletion failed/);
    });

    it('does not delete an already-cleaned destination again when its transfer is canceled', async () => {
        const controller = new AbortController();
        const chunk = harness.deferNextChunk();
        let allocated = true;
        const result = downloadDaemonWorkspaceFileToDestination({
            ...harness.scope, request: { path: 'clip.mp4', asZip: false }, signal: controller.signal,
            destination: { writeBytes: async () => {}, close: async () => {}, cleanup: async () => {
                if (!allocated) throw new Error('File already removed');
                allocated = false;
            } },
        });
        await Promise.race([chunk.entered, result.then(outcome => {
            throw new Error('Transfer settled before entering its first chunk', { cause: outcome });
        })]);
        controller.abort();
        chunk.release();
        await expect(result).resolves.toMatchObject({ ok: false });
        expect(allocated).toBe(false);
        // The separately authorized cancellation acknowledgement has its own lease.
        expect(harness.requests.filter(({ url }) => new URL(url).pathname.endsWith('/complete'))).toHaveLength(1);
        expect(harness.nativeTunnelStarts).toHaveLength(2);
        expect([...harness.nativeTunnelStops].sort()).toEqual(['workspace-download-lease-1', 'workspace-download-lease-2']);
    });

});
