import { getEventListeners } from 'node:events';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import Ajv from 'ajv';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { McpServer, type JsonSchemaValidator, type ListToolsResult, type McpServerOptions } from '@/mcp/sdk/server';
import { ProtocolError, ProtocolErrorCode } from '@/mcp/sdk/server';
import { describe, expect, it, vi } from 'vitest';

import { serveSessionMcpRelayConnection, type SessionMcpRelayHost } from './sessionMcpRelayEndpoint';
import { startPluginHostedMcpLoopbackServer } from '@/mcp/hosted/startPluginHostedMcpLoopbackServer';
import type { PluginHostedMcpServerSpec } from '@/mcp/hosted/runtimeTypes';

type Deferred<T> = Readonly<{
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
}>;

function createDeferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const testFixtureJsonSchemaValidator: NonNullable<McpServerOptions['jsonSchemaValidator']> = {
    getValidator<T>(): JsonSchemaValidator<T> {
        return (input: unknown) => ({ valid: true as const, data: input as T, errorMessage: undefined });
    },
};

describe('Session MCP relay & plugin-hosted loopback lazy validator cost contracts (zero vi.mock)', () => {
    it('avoids per-request Ajv format setup in serveSessionMcpRelayConnection while preserving 1:1 work counts, reverse-order concurrent completion, partial failures, and pre/mid-flight cancellation', async () => {
        // 1) Pre-aborted lifetimeSignal closes immediately with 0 upstream server creations and 0 Ajv setup.
        const preAborted = new AbortController();
        preAborted.abort(new Error('pre-aborted'));
        const preIn = new PassThrough();
        const preOut = new PassThrough();
        let preCreateCalls = 0;
        const preAjvSpy = vi.spyOn(Ajv.prototype, 'addFormat');
        try {
            await serveSessionMcpRelayConnection(
                {
                    input: preIn,
                    output: preOut,
                    close: () => { preIn.destroy(); preOut.destroy(); },
                    isClosed: () => preIn.destroyed,
                    onClose: (listener) => preIn.once('close', listener),
                },
                {},
                {
                    lifetimeSignal: preAborted.signal,
                    createRequestServer: async () => {
                        preCreateCalls += 1;
                        throw new Error('Must not create upstream server when pre-aborted');
                    },
                },
            );
            expect(preIn.destroyed).toBe(true);
            expect(preCreateCalls).toBe(0);
            expect(preAjvSpy).toHaveBeenCalledTimes(0);
        } finally {
            preAjvSpy.mockRestore();
            preIn.destroy();
            preOut.destroy();
        }

        // 2) Live relay session: concurrent reverse-order completion, partial failure, mid-flight cancel, and resources.
        const lifetime = new AbortController();
        const input = new PassThrough();
        const output = new PassThrough();
        const lines = createInterface({ input: output });
        const close = () => { input.destroy(); output.destroy(); };

        const longToolName = 'very_long_plugin_namespace_relay_tool_name_exceeding_budget';
        const upstreamCreations = { call: 0, list_tools: 0, read: 0 } satisfies Record<Parameters<SessionMcpRelayHost['createRequestServer']>[0]['kind'], number>;
        const toolCallCounts = new Map<string, number>();
        const deferredByKey = new Map<string, Deferred<string>>();
        const arrivedKeys: string[] = [];
        let activeDeferred = 0;
        let maxInFlightDeferred = 0;
        let abortedCalls = 0;
        const cancelStarted = createDeferred<void>();

        for (const key of ['k1', 'k2', 'k3']) {
            deferredByKey.set(key, createDeferred<string>());
        }

        const createRequestServer: SessionMcpRelayHost['createRequestServer'] = async ({ kind }) => {
            upstreamCreations[kind] += 1;
            const upstream = new McpServer(
                { name: 'relay-upstream', version: '1' },
                {
                    capabilities: { tools: {}, resources: { subscribe: true } },
                    jsonSchemaValidator: testFixtureJsonSchemaValidator,
                },
            );
            upstream.server.setRequestHandler('tools/list', async (): Promise<ListToolsResult> => ({
                tools: [
                    {
                        name: 'deferred_echo',
                        description: 'Echo after deferred release',
                        inputSchema: { type: 'object' as const, properties: { key: { type: 'string' } } },
                    },
                    {
                        name: 'echo',
                        description: 'Immediate echo',
                        inputSchema: { type: 'object' as const, properties: { text: { type: 'string' } } },
                    },
                    {
                        name: longToolName,
                        description: 'Long aliased tool',
                        inputSchema: { type: 'object' as const, properties: {} },
                    },
                    {
                        name: 'fail_mcp',
                        description: 'Fail with invalid params',
                        inputSchema: { type: 'object' as const, properties: {} },
                    },
                    {
                        name: 'wait_cancel',
                        description: 'Wait for abort signal',
                        inputSchema: { type: 'object' as const, properties: {} },
                    },
                ],
            }));
            upstream.server.setRequestHandler('tools/call', async (request, ctx) => {
                const { signal } = ctx.mcpReq;
                const name = request.params.name;
                toolCallCounts.set(name, (toolCallCounts.get(name) ?? 0) + 1);
                if (name === 'deferred_echo') {
                    const key = String(request.params.arguments?.key ?? '');
                    arrivedKeys.push(key);
                    activeDeferred += 1;
                    maxInFlightDeferred = Math.max(maxInFlightDeferred, activeDeferred);
                    try {
                        const value = await deferredByKey.get(key)!.promise;
                        return { content: [{ type: 'text' as const, text: value }] };
                    } finally {
                        activeDeferred -= 1;
                    }
                }
                if (name === 'echo') {
                    return { content: [{ type: 'text' as const, text: `echo:${String(request.params.arguments?.text ?? '')}` }] };
                }
                if (name === longToolName) {
                    return { content: [{ type: 'text' as const, text: 'aliased-ok' }] };
                }
                if (name === 'fail_mcp') {
                    throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'upstream invalid input');
                }
                if (name === 'wait_cancel') {
                    cancelStarted.resolve();
                    await new Promise<void>((resolve) => {
                        if (signal.aborted) {
                            resolve();
                            return;
                        }
                        signal.addEventListener('abort', () => resolve(), { once: true });
                    });
                    abortedCalls += 1;
                    return { content: [{ type: 'text' as const, text: 'aborted' }] };
                }
                return { content: [{ type: 'text' as const, text: 'unknown' }], isError: true };
            });
            upstream.server.setRequestHandler('resources/list', async () => ({
                resources: [{ uri: 'happier://doc/1', name: 'Doc 1' }],
            }));
            upstream.server.setRequestHandler('resources/read', async (request) => ({
                contents: [{ uri: request.params.uri, text: 'doc-body' }],
            }));
            return upstream;
        };

        const responsesById = new Map<number, Deferred<Record<string, unknown>>>();
        lines.on('line', (line) => {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (typeof msg.id === 'number') {
                const waiter = responsesById.get(msg.id);
                if (waiter) {
                    responsesById.delete(msg.id);
                    waiter.resolve(msg);
                }
            }
        });

        const send = (message: object) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
        const request = (id: number, method: string, params: object = {}): Promise<Record<string, unknown>> => {
            const waiter = createDeferred<Record<string, unknown>>();
            responsesById.set(id, waiter);
            send({ id, method, params });
            return waiter.promise;
        };

        const ajvAddFormatSpy = vi.spyOn(Ajv.prototype, 'addFormat');
        try {
            await serveSessionMcpRelayConnection(
                {
                    input,
                    output,
                    close,
                    isClosed: () => input.destroyed,
                    onClose: (listener) => input.once('close', listener),
                },
                { toolNameMaxLength: 32 },
                {
                    lifetimeSignal: lifetime.signal,
                    createRequestServer,
                    forwardResources: true,
                },
            );

            const init = await request(1, 'initialize', {
                protocolVersion: '2024-11-05',
                capabilities: {},
                clientInfo: { name: 'agent-relay-v2', version: '1' },
            });
            expect(init).toMatchObject({ id: 1, result: { capabilities: { tools: {} } } });
            send({ method: 'notifications/initialized', params: {} });
            // The legacy Session peer gets one shared tool-discovery feed before any calls.
            await expect.poll(() => upstreamCreations.read).toBe(1);
            expect(upstreamCreations).toEqual({ call: 0, list_tools: 0, read: 1 });

            // 1) tools/list with alias projection.
            const listed = await request(2, 'tools/list');
            const tools = ((listed.result as { tools?: Array<{ name: string }> })?.tools ?? []);
            const aliasTool = tools.find((t) => !['deferred_echo', 'echo', 'fail_mcp', 'wait_cancel'].includes(t.name));
            expect(aliasTool).toBeDefined();
            expect(aliasTool!.name).not.toBe(longToolName);
            expect(aliasTool!.name.length).toBeLessThanOrEqual(32);

            // 2) Concurrent reverse-order completion (3 -> 2 -> 1) preserving deterministic mapping & 1:1 counts.
            const p101 = request(101, 'tools/call', { name: 'deferred_echo', arguments: { key: 'k1' } });
            const p102 = request(102, 'tools/call', { name: 'deferred_echo', arguments: { key: 'k2' } });
            const p103 = request(103, 'tools/call', { name: 'deferred_echo', arguments: { key: 'k3' } });
            await expect.poll(() => arrivedKeys.length).toBe(3);
            expect(maxInFlightDeferred).toBe(3);

            // Resolve strictly in reverse order: k3 -> k2 -> k1.
            deferredByKey.get('k3')!.resolve('res-103');
            deferredByKey.get('k2')!.resolve('res-102');
            deferredByKey.get('k1')!.resolve('res-101');

            const ordered = await Promise.all([p101, p102, p103]);
            expect(ordered.map((r) => ({
                id: r.id,
                text: ((r.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text),
            }))).toEqual([
                { id: 101, text: 'res-101' },
                { id: 102, text: 'res-102' },
                { id: 103, text: 'res-103' },
            ]);

            // 3) Partial-failure determinism under concurrent calls (failure never corrupts sibling).
            const [failRes, okSiblingRes, aliasRes] = await Promise.all([
                request(201, 'tools/call', { name: 'fail_mcp', arguments: {} }),
                request(202, 'tools/call', { name: 'echo', arguments: { text: 'sibling-ok' } }),
                request(203, 'tools/call', { name: aliasTool!.name, arguments: {} }),
            ]);
            expect(failRes).toMatchObject({
                id: 201,
                result: {
                    isError: true,
                    content: [{ type: 'text', text: expect.stringContaining('upstream invalid input') }],
                },
            });
            expect(okSiblingRes).toMatchObject({
                id: 202,
                result: { content: [{ type: 'text', text: 'echo:sibling-ok' }] },
            });
            expect(aliasRes).toMatchObject({
                id: 203,
                result: { content: [{ type: 'text', text: 'aliased-ok' }] },
            });

            // 4) Mid-flight cancellation via notifications/cancelled aborts ONLY the cancelled call.
            send({ id: 301, method: 'tools/call', params: { name: 'wait_cancel', arguments: {} } });
            await cancelStarted.promise;
            const duringCancelSibling = request(302, 'tools/call', { name: 'echo', arguments: { text: 'unaffected' } });
            send({ method: 'notifications/cancelled', params: { requestId: 301, reason: 'stop-301' } });
            await expect.poll(() => abortedCalls).toBe(1);
            expect(await duringCancelSibling).toMatchObject({
                id: 302,
                result: { content: [{ type: 'text', text: 'echo:unaffected' }] },
            });

            // 5) Resources list + read.
            expect(await request(401, 'resources/list')).toMatchObject({
                id: 401,
                result: { resources: [{ uri: 'happier://doc/1', name: 'Doc 1' }] },
            });
            expect(await request(402, 'resources/read', { uri: 'happier://doc/1' })).toMatchObject({
                id: 402,
                result: { contents: [{ uri: 'happier://doc/1', text: 'doc-body' }] },
            });

            // One catalog request, eight executions, and two resource reads plus the shared feed.
            expect(upstreamCreations).toEqual({ call: 8, list_tools: 1, read: 3 });
            expect(toolCallCounts.get('deferred_echo')).toBe(3);
            expect(toolCallCounts.get('fail_mcp')).toBe(1);
            expect(toolCallCounts.get('echo')).toBe(2);
            expect(toolCallCounts.get(longToolName)).toBe(1);
            expect(toolCallCounts.get('wait_cancel')).toBe(1);
            expect(ajvAddFormatSpy).toHaveBeenCalledTimes(0);

            // Clean mid-flight lifetime abort removes abort listener without leak.
            lifetime.abort();
            expect(getEventListeners(lifetime.signal, 'abort')).toHaveLength(0);
        } finally {
            ajvAddFormatSpy.mockRestore();
            lifetime.abort();
            close();
            lines.close();
        }
    });

    it('avoids per-request Ajv format setup on startPluginHostedMcpLoopbackServer while preserving reverse-order concurrent completion, partial failures, and mid-flight cancellation', async () => {
        const deferredByKey = new Map<string, Deferred<number>>();
        for (const key of ['h1', 'h2', 'h3']) {
            deferredByKey.set(key, createDeferred<number>());
        }
        const arrivedHosted: string[] = [];
        let hostedDeferredCount = 0;
        let hostedCancelAborted = 0;
        const hostedCancelStarted = createDeferred<void>();

        const spec: PluginHostedMcpServerSpec = {
            id: 'hosted-lazy-v2',
            name: 'hosted_lazy_v2',
            title: 'Hosted Lazy V2',
            transport: { kind: 'hosted' },
            hosted: {
                tools: [
                    {
                        name: 'acme.hosted.deferred_double',
                        title: 'Deferred Double',
                        description: 'Doubles a number after deferred release',
                        inputSchema: {
                            type: 'object',
                            properties: { key: { type: 'string' }, n: { type: 'number' } },
                            required: ['key', 'n'],
                            additionalProperties: false,
                        },
                        outputSchema: {
                            type: 'object',
                            properties: { doubled: { type: 'number' } },
                            required: ['doubled'],
                            additionalProperties: false,
                        },
                        handler: async (args) => {
                            hostedDeferredCount += 1;
                            const { key, n } = args as { key: string; n: number };
                            const deferred = deferredByKey.get(key);
                            let out = n * 2;
                            if (deferred) {
                                arrivedHosted.push(key);
                                out = await deferred.promise;
                            }
                            return {
                                content: [{ type: 'text', text: String(out) }],
                                structuredContent: { doubled: out },
                            };
                        },
                    },
                    {
                        name: 'acme.hosted.bad_out',
                        title: 'Bad Output',
                        description: 'Returns invalid structured output',
                        inputSchema: { type: 'object', properties: {} },
                        outputSchema: {
                            type: 'object',
                            properties: { ok: { type: 'boolean' } },
                            required: ['ok'],
                            additionalProperties: false,
                        },
                        handler: async () => ({
                            content: [{ type: 'text', text: 'raw-secret' }],
                            structuredContent: { ok: 'wrong-type' },
                        }),
                    },
                    {
                        name: 'acme.hosted.wait_cancel',
                        title: 'Wait Cancel',
                        description: 'Waits for request cancellation',
                        inputSchema: {
                            type: 'object',
                            properties: { warm: { type: 'boolean' } },
                        },
                        handler: async (args, context) => {
                            if ((args as { warm?: boolean })?.warm === true) {
                                return { content: [{ type: 'text', text: 'warmed' }] };
                            }
                            hostedCancelStarted.resolve();
                            await new Promise<void>((resolve) => {
                                if (context.signal.aborted) {
                                    resolve();
                                    return;
                                }
                                context.signal.addEventListener('abort', () => resolve(), { once: true });
                            });
                            hostedCancelAborted += 1;
                            return { content: [{ type: 'text', text: 'cancelled' }] };
                        },
                    },
                ],
            },
        };

        const server = await startPluginHostedMcpLoopbackServer({
            pluginId: 'acme.hosted',
            spec,
        });
        const client = new Client(
            { name: 'hosted-lazy-v2-client', version: '1.0.0' },
            { jsonSchemaValidator: testFixtureJsonSchemaValidator },
        );
        const transport = new StreamableHTTPClientTransport(new URL(server.endpoint.url), {
            requestInit: { headers: server.endpoint.headers },
        });
        const cancelClient = new Client(
            { name: 'hosted-lazy-v2-cancel-client', version: '1.0.0' },
            { jsonSchemaValidator: testFixtureJsonSchemaValidator },
        );
        const cancelTransport = new StreamableHTTPClientTransport(new URL(server.endpoint.url), {
            requestInit: { headers: server.endpoint.headers },
        });
        try {
            await client.connect(transport);
            await cancelClient.connect(cancelTransport);
            // Warm lazy per-tool plugin JSON Schema validators once before measuring steady-state HTTP requests.
            expect(await client.callTool({ name: 'acme.hosted.deferred_double', arguments: { key: 'warm', n: 1 } }))
                .toMatchObject({ structuredContent: { doubled: 2 } });
            expect(await client.callTool({ name: 'acme.hosted.bad_out', arguments: {} }))
                .toMatchObject({ isError: true, content: [{ type: 'text', text: 'Invalid MCP tool output' }] });
            expect(await client.callTool({ name: 'acme.hosted.wait_cancel', arguments: { warm: true } }))
                .toMatchObject({ content: [{ type: 'text', text: 'warmed' }] });
            hostedDeferredCount = 0;

            const ajvAddFormatSpy = vi.spyOn(Ajv.prototype, 'addFormat');
            try {
                // 1) listTools
                const listed = await client.listTools();
                expect(listed.tools.map((t) => t.name)).toEqual([
                    'acme.hosted.deferred_double',
                    'acme.hosted.bad_out',
                    'acme.hosted.wait_cancel',
                ]);

                // 2) Concurrent reverse-order HTTP completion (h3 -> h2 -> h1) + deterministic ordering.
                const c1 = client.callTool({ name: 'acme.hosted.deferred_double', arguments: { key: 'h1', n: 10 } });
                const c2 = client.callTool({ name: 'acme.hosted.deferred_double', arguments: { key: 'h2', n: 20 } });
                const c3 = client.callTool({ name: 'acme.hosted.deferred_double', arguments: { key: 'h3', n: 30 } });
                await expect.poll(() => arrivedHosted.length).toBe(3);

                deferredByKey.get('h3')!.resolve(60);
                deferredByKey.get('h2')!.resolve(40);
                deferredByKey.get('h1')!.resolve(20);

                const results = await Promise.all([c1, c2, c3]);
                expect(results.map((r) => r.structuredContent)).toEqual([
                    { doubled: 20 },
                    { doubled: 40 },
                    { doubled: 60 },
                ]);
                expect(hostedDeferredCount).toBe(3);

                // 3) Partial failure determinism alongside valid call.
                const [invalidIn, invalidOut, validSibling] = await Promise.all([
                    client.callTool({ name: 'acme.hosted.deferred_double', arguments: { key: 'warm', n: 'bad' } }),
                    client.callTool({ name: 'acme.hosted.bad_out', arguments: {} }),
                    client.callTool({ name: 'acme.hosted.deferred_double', arguments: { key: 'warm', n: 21 } }),
                    expect(client.callTool({ name: 'acme.hosted.missing', arguments: {} })).rejects.toMatchObject({
                        code: ErrorCode.InvalidParams,
                    }),
                ]);
                expect(invalidIn).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Invalid MCP tool input' }] });
                expect(invalidOut).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Invalid MCP tool output' }] });
                expect(validSibling).toMatchObject({ structuredContent: { doubled: 42 } });
                expect(hostedDeferredCount).toBe(4);

                // 4) Mid-flight HTTP client disconnect aborts the in-flight stateless hosted tool context signal.
                const cancelledCall = cancelClient.callTool({ name: 'acme.hosted.wait_cancel', arguments: {} });
                await hostedCancelStarted.promise;
                await cancelTransport.close();
                await expect(cancelledCall).rejects.toBeDefined();
                await expect.poll(() => hostedCancelAborted).toBe(1);

                // Steady-state HTTP POST requests must trigger 0 per-request Ajv format initializations.
                expect(ajvAddFormatSpy).toHaveBeenCalledTimes(0);
            } finally {
                ajvAddFormatSpy.mockRestore();
            }
        } finally {
            await cancelClient.close().catch(() => undefined);
            await client.close();
            await server.dispose();
        }
    });
});
