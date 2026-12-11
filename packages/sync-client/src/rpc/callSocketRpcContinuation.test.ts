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
