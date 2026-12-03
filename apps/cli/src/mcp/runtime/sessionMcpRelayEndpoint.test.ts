import { getEventListeners, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';

import { serveSessionMcpRelayConnection } from './sessionMcpRelayEndpoint';

it.each(['session', 'peer'] as const)('leaves no relay transport when the %s closes during setup', async closer => {
    const lifetime = new AbortController();
    const input = new PassThrough();
    const output = new PassThrough();
    const close = vi.fn(() => { input.destroy(); output.destroy(); });
    const createRequestServer = vi.fn(() => Promise.reject(new Error('No request is admitted')));
    const closed = once(input, 'close');

    try {
        const setup = serveSessionMcpRelayConnection({ input, output, close, isClosed: () => input.destroyed,
            onClose: listener => input.once('close', listener) }, {}, { lifetimeSignal: lifetime.signal, createRequestServer });
        if (closer === 'session') lifetime.abort();
        else input.destroy();
        await setup;

        expect(input.destroyed).toBe(true);
        expect(close).toHaveBeenCalledTimes(closer === 'session' ? 1 : 0);
        expect(input.listenerCount('data')).toBe(0);
        expect(getEventListeners(lifetime.signal, 'abort')).toHaveLength(0);
        expect(createRequestServer).not.toHaveBeenCalled();
    } finally {
        input.destroy();
        output.destroy();
        lifetime.abort();
        await closed;
    }
});
