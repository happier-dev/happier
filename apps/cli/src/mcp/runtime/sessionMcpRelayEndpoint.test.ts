import { getEventListeners, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { McpServer } from "@modelcontextprotocol/server";
import { expect, it, vi } from 'vitest';
import { createMcp2026RequestMetadataV1, MCP_RESULT_TYPE_COMPLETE, MCP_SUBSCRIPTION_ID_META_KEY } from '@happier-dev/protocol/mcp/protocol2026V1';

import { serveSessionMcpRelayConnection, type SessionMcpRelayHost } from './sessionMcpRelayEndpoint';
import { registerMcpWatchSubscriptions } from '@/mcp/resources/watchSubscriptions';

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

it('relays a Session watch on the admitted stdio connection until that request is cancelled', async () => {
    const lifetime = new AbortController();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const replies = lines[Symbol.asyncIterator]();
    const close = () => { input.destroy(); output.destroy(); };
    const metadata = createMcp2026RequestMetadataV1({ name: 'agent', version: '1' }, {});
    const uri = 'happier://watch/' + Buffer.from(JSON.stringify({ target: { kind: 'session', serverId: 'home', sessionId: 'session' }, condition: { kind: 'terminal' } })).toString('base64url');
    const cancelled = vi.fn();
    let update: (() => Promise<void>) | undefined;
    const createRequestServer: SessionMcpRelayHost['createRequestServer'] = async ({ watchSession }) => {
        const upstream = new McpServer({ name: 'resource-owner', version: '1' }, { capabilities: { resources: { subscribe: true } } });

        registerMcpWatchSubscriptions({ server: upstream, session: watchSession, defaultSessionId: 'session',
            execute: async (_tool, _args, _session, extra) => {
                const signal = extra?.signal;
                if (!signal) throw new Error('Expected watch cancellation signal');
                await extra?.onWaitSnapshot?.({ revision: 0 });
                update = async () => { await extra?.onWaitSnapshot?.({ revision: 1 }); };
                await new Promise<void>(resolve => {
                    if (signal.aborted) resolve();
                    else signal.addEventListener('abort', () => resolve(), { once: true });
                });
                cancelled();
                return { ok: true, result: {} };
            },
        });
        return upstream;
    };
    const send = (message: object) => input.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const reply = async () => {
        const next = await replies.next();
        if (next.done) throw new Error('Relay closed before replying');
        return JSON.parse(next.value);
    };
    try {
        await serveSessionMcpRelayConnection({ input, output, close, isClosed: () => input.destroyed,
            onClose: listener => input.once('close', listener) }, {}, {
            lifetimeSignal: lifetime.signal, createRequestServer,
        });
        send({ id: 'discover', method: 'server/discover', params: { _meta: metadata } });
        expect(await reply()).toMatchObject({ id: 'discover', result: { supportedVersions: expect.arrayContaining(['2026-07-28']) } });
        send({ id: 'agent-watch', method: 'subscriptions/listen',
            params: { _meta: metadata, notifications: { resourceSubscriptions: [uri] } } });
        expect(await reply()).toMatchObject({ method: 'notifications/subscriptions/acknowledged',
            params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: 'agent-watch' } } });
        await expect.poll(() => update).toBeDefined();
        await update?.();
        expect(await reply()).toMatchObject({ method: 'notifications/resources/updated',
            params: { uri, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: 'agent-watch' } } });
        send({ method: 'notifications/cancelled', params: { requestId: 'agent-watch' } });
        await expect.poll(() => cancelled.mock.calls.length).toBe(1);
    } finally {
        lifetime.abort();
        close();
        lines.close();
    }
});

it.each(['2025-11-25', '2026-07-28'] as const)('relays read-only resources to %s without forwarding subscriptions', async version => {
    const lifetime = new AbortController();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output });
    const replies = lines[Symbol.asyncIterator]();
    const subscribe = vi.fn(async () => ({}));
    const createRequestServer = async () => {
        const upstream = new McpServer({ name: 'resource-owner', version: '1' }, { capabilities: { resources: { subscribe: true } } });
        upstream.server.setRequestHandler('resources/list', async () => ({
            resources: [{ uri: 'test://resource', name: 'resource' }],
        }));
        upstream.server.setRequestHandler('resources/subscribe', subscribe);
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
            lifetimeSignal: lifetime.signal, createRequestServer, forwardResources: 'read', sessionId: 'mixed-wire-session',
        });
        if (version === '2025-11-25') {
            const initialized = await request(1, 'initialize', { protocolVersion: version, capabilities: {},
                clientInfo: { name: 'read-only-client', version: '1' } });
            expect(initialized.result.capabilities.resources).toEqual({});
            expect(await request(2, 'resources/list')).toMatchObject({
                result: { resources: [{ uri: 'test://resource' }] },
            });
            expect(await request(3, 'resources/subscribe', { uri: 'test://resource' }))
                .toMatchObject({ error: { code: -32601 } });
        } else {
            const _meta = createMcp2026RequestMetadataV1({ name: 'read-only-client', version: '1' }, {});
            expect(await request(4, 'server/discover', { _meta })).toMatchObject({ result: { capabilities: { resources: {} } } });
            // Native serving acknowledges only the filters the advertised capabilities honor.
            expect(await request(5, 'subscriptions/listen', { _meta, notifications: { resourceSubscriptions: ['test://resource'] } }))
                .toMatchObject({ method: 'notifications/subscriptions/acknowledged', params: { notifications: {} } });
            input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 5 } }) + '\n');
            expect(await request(6, 'resources/list', { _meta })).toMatchObject({
                result: { resultType: MCP_RESULT_TYPE_COMPLETE, resources: [{ uri: 'test://resource' }] },
            });
        }
        expect(subscribe).not.toHaveBeenCalled();
    } finally {
        lifetime.abort();
        close();
        lines.close();
    }
});
