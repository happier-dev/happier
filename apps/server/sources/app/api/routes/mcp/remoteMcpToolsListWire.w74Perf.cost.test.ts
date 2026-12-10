import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
    createRemoteMcpToolsListCatalog,
    sendRemoteMcpToolsListResponse,
    type RemoteMcpWireTool,
} from './remoteMcpToolsListWire';

afterEach(() => {
    vi.restoreAllMocks();
});

function createMockReply() {
    let payload: unknown;
    const reply = {
        code: () => reply,
        header: () => reply,
        send: (body: unknown) => {
            payload = body;
            return reply;
        },
        readPayload: () => payload,
    };
    return reply;
}

describe('remoteMcpToolsListWire W74 query search cost contract', () => {
    it('avoids per-query O(N) toLowerCase allocations across 600 tools on repeated query searches', async () => {
        const tools: RemoteMcpWireTool[] = Array.from({ length: 600 }, (_, i) => ({
            name: `happier_domain_${i}_action`,
            description: `Execute action number ${i} for Deployment Environment Management`,
            inputSchema: { type: 'object', properties: {} },
            annotations: { title: `Domain Action ${i}`, readOnlyHint: i % 2 === 0, destructiveHint: false },
        }));
        const catalog = createRemoteMcpToolsListCatalog(tools);
        const request = { headers: { 'accept-encoding': 'identity' } } as unknown as FastifyRequest;
        const prefixBuf = Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"tools":', 'utf8');

        const warmReply = createMockReply();
        await sendRemoteMcpToolsListResponse({
            request,
            reply: warmReply as unknown as FastifyReply,
            requestId: 1,
            protocolVersion: '2025-11-25',
            params: { query: 'action 42', limit: 10 },
            prefixBuf,
            catalog,
        });
        const warmJson = JSON.parse((warmReply.readPayload() as Buffer).toString('utf8')) as {
            result: { tools: RemoteMcpWireTool[] };
        };
        expect(warmJson.result.tools.map((t) => t.name)).toContain('happier_domain_42_action');

        const lowerSpy = vi.spyOn(String.prototype, 'toLowerCase');
        for (let i = 0; i < 20; i += 1) {
            const reply = createMockReply();
            await sendRemoteMcpToolsListResponse({
                request,
                reply: reply as unknown as FastifyReply,
                requestId: i + 2,
                protocolVersion: '2025-11-25',
                params: { query: `deployment ${i}`, limit: 5 },
                prefixBuf,
                catalog,
            });
            const parsed = JSON.parse((reply.readPayload() as Buffer).toString('utf8')) as {
                result: { tools: RemoteMcpWireTool[] };
            };
            expect(parsed.result.tools.length).toBeGreaterThan(0);
        }

        expect(lowerSpy.mock.calls.length).toBeLessThan(100);
    });
});
