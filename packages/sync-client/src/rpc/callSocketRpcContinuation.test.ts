import { expect, it, vi } from 'vitest';

import { createSocketRpcContinuation } from './callSocketRpc.js';

it('does not send an acknowledged continuation whose encryption was held across cancellation', async () => {
    const controller = new AbortController();
    let releaseEncryption!: (ciphertext: string) => void;
    const encrypted = new Promise<string>(resolve => { releaseEncryption = resolve; });
    const started = vi.fn();
    const emit = vi.fn();
    const continuation = createSocketRpcContinuation({
        socket: { connected: true, emit, on: () => {}, off: () => {} },
        requestId: 'target-request', method: 'machine:test',
        content: { mode: 'e2ee', cipher: {
            encryptRaw: async () => { started(); return await encrypted; },
            decryptRaw: async () => null,
        } },
        returnTo: { socketId: 'peer', requestId: 'caller-request' },
        signal: controller.signal,
        onRequest: async () => null,
    });
    const result = continuation.call('result').catch(error => error);
    try {
        await expect.poll(() => started.mock.calls.length).toBe(1);
        controller.abort();
        releaseEncryption('ciphertext');
        const settled = await Promise.race([result, new Promise(resolve => setTimeout(() => resolve('pending'), 0))]);
        expect(emit).not.toHaveBeenCalled();
        expect(settled).toBeInstanceOf(Error);
    } finally { continuation.dispose(); }
});

it('settles an outstanding callback when its relay closes the App side', async () => {
    let receive!: (value: unknown) => void;
    let sent!: () => void;
    const emitted = new Promise<void>(resolve => { sent = resolve; });
    const continuation = createSocketRpcContinuation({
        socket: { emit: sent, on: (_event, listener) => { receive = listener; }, off: () => {} },
        requestId: 'target-request', method: 'machine:test', content: { mode: 'plain' },
        returnTo: { socketId: 'peer', requestId: 'caller-request' },
        onRequest: async () => null,
    });
    try {
        const callback = continuation.call({ collectionId: 'saved-queries' }).catch(error => error);
        await emitted;
        receive({ requestId: 'wrong-request', closed: true });
        receive({ requestId: 'target-request', closed: true });
        const outcome = await Promise.race([callback, new Promise(resolve => setImmediate(() => resolve('pending')))]);
        expect(outcome).toMatchObject({ name: 'AbortError' });
        await expect(continuation.call({ collectionId: 'saved-queries' })).rejects.toMatchObject({ name: 'AbortError' });
    } finally { continuation.dispose(); }
});
