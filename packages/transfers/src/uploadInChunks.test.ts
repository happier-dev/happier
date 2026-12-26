import { setImmediate } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { uploadInChunks } from './uploadInChunks';
import { createEncryptedTransferChunkEnvelope, createTransferRecipientKeyPair } from './node/voiceTransferChunkEncryption';

it('retains the native encryption preparation cause for the transfer caller', async () => {
    const payload = Buffer.from([0, 255, 42]);
    const upload = (recipientPublicKeyBase64: string) => uploadInChunks({ totalBytes: payload.length,
        init: async () => ({ success: true, uploadId: 'cause-probe', chunkSizeBytes: payload.length }),
        readBytes: async () => payload,
        prepareChunk: async ({ uploadId, index, bytes }) => createEncryptedTransferChunkEnvelope({
            transferId: uploadId, sequence: index, payload: Buffer.from(bytes), recipientPublicKeyBase64 }),
        // The network receiver boundary accepts the real encrypted chunk.
        sendChunk: async () => ({ success: true }), finalize: async () => ({ success: true }),
        abort: async () => ({ success: true }) });
    expect(await upload(createTransferRecipientKeyPair().recipientPublicKeyBase64)).toMatchObject({ success: true });
    const failed = await upload(Buffer.from([1]).toString('base64'));
    // Fails closed with fixed public prose; no key or cause text becomes an enumerable field.
    expect(failed).toEqual({ success: false, error: 'Upload chunk encryption failed' });
    expect(readActionOutputDiagnostic(failed)?.failureCause).toMatchObject({ errorClass: 'Error' });
});

it('returns a typed failure when the next read rejects during a send', async () => {
    let startReadAhead!: () => void;
    const sending = new Promise<void>(resolve => { startReadAhead = resolve; });
    const result = await uploadInChunks({
        totalBytes: 2,
        init: async () => ({ success: true, uploadId: 'read-failure', chunkSizeBytes: 1 }),
        readBytes: async (offset) => {
            if (offset === 0) return Uint8Array.of(1);
            await sending;
            throw Object.assign(new Error('source read failed'), { code: 'EIO' });
        },
        prepareChunk: async ({ index }) => index,
        sendChunk: async () => {
            startReadAhead();
            await setImmediate();
            return { success: true };
        },
        finalize: async () => ({ success: true }),
    });

    expect(result).toEqual({ success: false, error: 'source read failed', errorCode: 'EIO' });
});

it('waits for the pending read before cleanup when a send throws', async () => {
    let finishRead!: () => void;
    const readPending = new Promise<void>(resolve => { finishRead = resolve; });
    const events: string[] = [];
    const sendFailure = new Error('transport failed');
    const upload = uploadInChunks({
        totalBytes: 2,
        init: async () => ({ success: true, uploadId: 'send-failure', chunkSizeBytes: 1 }),
        readBytes: async (offset) => {
            if (offset === 0) return Uint8Array.of(1);
            await readPending;
            events.push('read settled');
            throw new Error('source read failed during cleanup');
        },
        prepareChunk: async ({ index }) => index,
        sendChunk: async () => { throw sendFailure; },
        finalize: async () => ({ success: true }),
        abort: async () => { events.push('aborted'); },
    });

    const rejected = expect(upload).rejects.toBe(sendFailure);
    await setImmediate();
    finishRead();
    await rejected;
    expect(events).toEqual(['read settled', 'aborted']);
});

it('waits for a read already in flight on cancellation and skips its send', async () => {
    let finishRead!: () => void;
    const readPending = new Promise<void>(resolve => { finishRead = resolve; });
    const controller = new AbortController();
    const events: string[] = [];
    const upload = uploadInChunks({
        totalBytes: 2,
        signal: controller.signal,
        init: async () => ({ success: true, uploadId: 'cancelled-read', chunkSizeBytes: 1 }),
        readBytes: async (offset) => {
            if (offset === 0) return Uint8Array.of(1);
            await readPending;
            events.push('read settled');
            return Uint8Array.of(2);
        },
        prepareChunk: async ({ index }) => index,
        sendChunk: async (index) => {
            events.push(`sent ${index}`);
            return { success: true };
        },
        finalize: async () => ({ success: true }),
        abort: async () => { events.push('aborted'); },
    });

    await setImmediate();
    controller.abort();
    await setImmediate();
    finishRead();
    expect(await upload).toEqual({ success: false, error: 'Upload canceled' });
    expect(events).toEqual(['sent 0', 'read settled', 'aborted']);
});
