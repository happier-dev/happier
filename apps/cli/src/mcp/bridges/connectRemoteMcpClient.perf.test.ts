import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

const { canonicalCalls, lookupState } = vi.hoisted(() => ({
  canonicalCalls: { count: 0 },
  lookupState: { token: 'token-alpha' },
}));

vi.mock('@happier-dev/protocol/mcp/oauth/mcpOAuthResourceV1', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/mcp/oauth/mcpOAuthResourceV1')>();
  return {
    ...actual,
    canonicalMcpOAuthResourceUrlV1: (url: string) => {
      canonicalCalls.count += 1;
      return actual.canonicalMcpOAuthResourceUrlV1(url);
    },
  };
});

vi.mock('@happier-dev/plugin-sdk/connected-accounts/request-auth', () => ({
  createConnectedAccountRequestAuthClient: async () => ({
    lookupConnectedAccountRequestAuth: async () => ({
      headers: { Authorization: `Bearer ${lookupState.token}` },
      credentialContext: { accountId: 'acc-1' },
    }),
    reportConnectedAccountAuthFailure: async () => undefined,
  }),
}));

import { connectRemoteMcpClient, createRemoteMcpOutputRedaction } from './connectRemoteMcpClient';

describe('connectRemoteMcpClient & outputRedaction cost contracts (CM-B6, CM-B8)', () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await new Promise<void>(resolve => srv.close(() => resolve()));
    }
    canonicalCalls.count = 0;
    lookupState.token = 'token-alpha';
  });

  it('short-circuits projectRedactedBridgeOutput when zero redaction values exist, and redacts once values are added', () => {
    const redaction = createRemoteMcpOutputRedaction();
    const payload = {
      content: [{ type: 'text' as const, text: 'hello world' }],
      structuredContent: { ok: true, nested: { value: 'secret-123' } },
    };

    // Zero redaction values: O(1) short-circuit returns exact reference without cloning/parsing.
    expect(redaction.project(payload, CallToolResultSchema)).toBe(payload);

    // Once a secret is added, projection redacts it properly.
    redaction.add(['secret-123']);
    const redacted = redaction.project(payload, CallToolResultSchema) as typeof payload;
    expect(redacted).not.toBe(payload);
    expect(redacted.structuredContent.nested.value).toBe('[REDACTED]');
  });

  it('hoists canonicalResource and skips outputRedaction.add when OAuth headers are unchanged, but adds on rotation', async () => {
    const handleRequest = (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) {
          res.writeHead(202).end();
          return;
        }
        const body = JSON.parse(raw);
        if (body.id === undefined) {
          res.writeHead(202).end();
          return;
        }
        const result = body.method === 'initialize'
          ? { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'remote', version: '1' } }
          : body.method === 'tools/list'
            ? { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] }
            : { content: [{ type: 'text', text: 'pong' }] };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
      });
    };
    const server = createServer(handleRequest);
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('expected port');
    const url = `http://127.0.0.1:${address.port}/mcp`;

    const redaction = createRemoteMcpOutputRedaction();
    const addSpy = vi.spyOn(redaction, 'add');

    const client = await connectRemoteMcpClient({
      transport: 'http',
      url,
      headers: {},
      redactionValues: [],
      auth: { capabilityFile: '/tmp/unused-cap.json', resource: url },
    }, redaction);

    try {
      // Connect performs initialize + notifications/initialized (2 HTTP requests) with unchanged token-alpha.
      // Only 1 add() call should have happened for token-alpha.
      expect(addSpy).toHaveBeenCalledTimes(1);

      const canonicalBeforeCalls = canonicalCalls.count;
      await client.listTools();
      await client.callTool({ name: 'ping', arguments: {} });
      // Still same token-alpha: 0 additional add() calls!
      expect(addSpy).toHaveBeenCalledTimes(1);
      // 2 HTTP requests -> only 2 canonicalMcpOAuthResourceUrlV1(target) calls, NOT 4 (resource hoisted!).
      expect(canonicalCalls.count - canonicalBeforeCalls).toBe(2);

      // Rotate OAuth token -> must call add() once for the new token.
      lookupState.token = 'token-beta';
      await client.callTool({ name: 'ping', arguments: {} });
      expect(addSpy).toHaveBeenCalledTimes(2);
      expect(redaction.redact('leaked token-beta here')).toBe('leaked [REDACTED] here');

      // Subsequent call with token-beta -> skips add() again.
      await client.callTool({ name: 'ping', arguments: {} });
      expect(addSpy).toHaveBeenCalledTimes(2);
    } finally {
      await client.close();
    }
  });
});
