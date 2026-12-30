import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

const documentPicker = vi.hoisted(() => ({
    getDocumentAsync: vi.fn(),
}));
const uploadComposerMediaStageFromReaderSpy = vi.hoisted(() => vi.fn());
const runTransferFinalizeRecoveryMock = vi.hoisted(() => vi.fn());

vi.mock('expo-document-picker', () => documentPicker);
vi.mock('@/sync/domains/transfers/runtime/transferRuntime/families/composerMediaStageTransfers', () => ({
    uploadComposerMediaStageFromReader: (params: unknown) => uploadComposerMediaStageFromReaderSpy(params),
}));

vi.mock('@/components/transfers/recovery/runTransferFinalizeRecovery', () => ({
    runTransferFinalizeRecovery: (...args: unknown[]) => runTransferFinalizeRecoveryMock(...args),
}));

const executionTarget = { serverId: 'server-1', machineId: 'machine-1' } as const;
const owner = { pluginId: 'acme.issues', localId: 'issue' } as const;
// Load the real public export graph during collection, outside behavior budgets.
const { pickAndStageComposerMedia } = await import('./pickAndStageComposerMedia');

describe('pickAndStageComposerMedia', () => {
    afterEach(() => {
        documentPicker.getDocumentAsync.mockReset();
        uploadComposerMediaStageFromReaderSpy.mockReset();
        runTransferFinalizeRecoveryMock.mockReset();
    });

    it('stages exactly one requested image through the transfer carrier with its streamed digest', async () => {
        const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
        const file = new File([bytes], 'hero.png', { type: 'image/png' });
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const handle = {
            v: 1,
            id: 'stage-1',
            executionTarget,
            owner,
            mediaKind: 'image' as const,
            mimeType: 'image/png' as const,
            name: 'hero.png',
            sizeBytes: bytes.byteLength,
            sha256,
        };
        documentPicker.getDocumentAsync.mockResolvedValueOnce({
            canceled: false,
            assets: [{ file, uri: 'blob:hero', name: 'hero.png', mimeType: 'image/png' }],
        });
        uploadComposerMediaStageFromReaderSpy.mockImplementationOnce(async (params: {
            fileReader: Readonly<{
                sizeBytes: number;
                readBytes: (offset: number, length: number) => Promise<Uint8Array>;
                close: () => Promise<void>;
            }>;
        }) => {
            expect(params.fileReader.sizeBytes).toBe(bytes.byteLength);
            expect(await params.fileReader.readBytes(0, bytes.byteLength)).toEqual(bytes);
            await params.fileReader.close();
            return { success: true, handle };
        });

        await expect(pickAndStageComposerMedia({
            executionTarget,
            owner,
            kinds: ['image'],
        })).resolves.toEqual(handle);

        expect(documentPicker.getDocumentAsync).toHaveBeenCalledWith({
            multiple: false,
            type: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
        });
        expect(uploadComposerMediaStageFromReaderSpy).toHaveBeenCalledWith(expect.objectContaining({
            executionTarget,
            owner,
            mediaKind: 'image',
            mimeType: 'image/png',
            name: 'hero.png',
            sha256,
        }));
    });

    it('projects a retained direct-finalize continuation through the shared Retry or Discard presenter', async () => {
        const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
        const file = new File([bytes], 'hero.png', { type: 'image/png' });
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const handle = {
            v: 1,
            id: 'stage-1',
            executionTarget,
            owner,
            mediaKind: 'image' as const,
            mimeType: 'image/png' as const,
            name: 'hero.png',
            sizeBytes: bytes.byteLength,
            sha256,
        };
        const recovery = {
            kind: 'transfer_finalize_recovery' as const,
            expiresAt: Date.now() + 60_000,
            actions: ['retry_finalize', 'discard_staged'] as const,
            isActionable: () => true,
            invoke: vi.fn(),
        };
        documentPicker.getDocumentAsync.mockResolvedValueOnce({
            canceled: false,
            assets: [{ file, uri: 'blob:hero', name: 'hero.png', mimeType: 'image/png' }],
        });
        uploadComposerMediaStageFromReaderSpy.mockResolvedValueOnce({
            success: false,
            error: 'Finalize recovery is required',
            errorCode: 'TRANSFER_FINALIZE_RECOVERY_REQUIRED',
            recovery,
        });
        runTransferFinalizeRecoveryMock.mockResolvedValueOnce({
            status: 'finalized',
            response: { success: true, handle },
        });

        await expect(pickAndStageComposerMedia({
            executionTarget,
            owner,
            kinds: ['image'],
        })).resolves.toEqual(handle);

        expect(runTransferFinalizeRecoveryMock).toHaveBeenCalledWith(expect.objectContaining({ recovery }));
        expect(uploadComposerMediaStageFromReaderSpy).toHaveBeenCalledTimes(1);
        expect(recovery.invoke).not.toHaveBeenCalled();
    });

    it('fails closed when the platform returns a non-media MIME despite the requested filter', async () => {
        const file = new File([new Uint8Array([1, 2, 3])], 'notes.pdf', { type: 'application/pdf' });
        documentPicker.getDocumentAsync.mockResolvedValueOnce({
            canceled: false,
            assets: [{ file, uri: 'blob:notes', name: 'notes.pdf', mimeType: 'application/pdf' }],
        });

        await expect(pickAndStageComposerMedia({
            executionTarget,
            owner,
            kinds: ['image', 'video'],
        })).resolves.toBeNull();
        expect(uploadComposerMediaStageFromReaderSpy).not.toHaveBeenCalled();
    });
});
