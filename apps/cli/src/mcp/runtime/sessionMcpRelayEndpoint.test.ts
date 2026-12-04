import { getEventListeners, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListResourcesRequestSchema, SubscribeRequestSchema } from '@modelcontextprotocol/sdk/types.js';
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

it('relays read-only resources without advertising or forwarding subscriptions', async () => {
    const lifetime = new AbortController();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const replies = lines[Symbol.asyncIterator]();
    const subscribe = vi.fn(async () => ({}));
    const createRequestServer = async () => {
        const upstream = new McpServer({ name: 'resource-owner', version: '1' }, { capabilities: { resources: { subscribe: true } } });
        upstream.server.setRequestHandler(ListResourcesRequestSchema, async () => ({
            resources: [{ uri: 'test://resource', name: 'resource' }],
        }));
        upstream.server.setRequestHandler(SubscribeRequestSchema, subscribe);
        return upstream;
    };
    const close = () => { input.destroy(); output.destroy(); };
    const request = async (id: number, method: string, params: object = {}) => {
        input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        const reply = await replies.next();
        if (reply.done) throw new Error('Relay closed before replying');
        return JSON.parse(reply.value);
    };
    try {
        await serveSessionMcpRelayConnection({ input, output, close, isClosed: () => input.destroyed,
            onClose: listener => input.once('close', listener) }, {}, {
            lifetimeSignal: lifetime.signal, createRequestServer, forwardResources: 'read',
        });
        const initialized = await request(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {},
            clientInfo: { name: 'read-only-client', version: '1' } });
        expect(initialized.result.capabilities.resources).toEqual({});
        expect(await request(2, 'resources/list')).toMatchObject({
            result: { resources: [{ uri: 'test://resource' }] },
        });
        expect(await request(3, 'resources/subscribe', { uri: 'test://resource' }))
            .toMatchObject({ error: { code: -32601 } });
        expect(subscribe).not.toHaveBeenCalled();
    } finally {
        lifetime.abort();
        close();
        lines.close();
    }
});
