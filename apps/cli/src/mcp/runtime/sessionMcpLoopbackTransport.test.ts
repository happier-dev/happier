import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';

import { buildOutboundSessionMessagePayload } from '@/api/session/client/transport/outboundSessionMessagePayload';
import { prepareSessionMcpLoopbackTransport } from './sessionMcpLocalTransport';
import { buildCodexAppServerConfigOverrides } from '@happier-dev/plugins-codex/agent/runtime/appServer/config/overrides';
import { resolveHappierMcpServerConfig } from '@/agent/runtime/createHappierMcpBridge';
import { registerSessionMcpEndpointSession } from './sessionMcpHostEndpoint';

// The resolver supplies the shipped native binary path for the stdio fallback.
// This case never launches the executable.
vi.mock('@/subprocess/supervision/sessionHolder', async (importActual) => ({
  ...await importActual<typeof import('@/subprocess/supervision/sessionHolder')>(),
  resolveAgentSessionHolderExecutablePath: () => '/fixture/happier-session-holder',
}));

// The Windows (127.0.0.1) Session MCP transport, exercised on any host: the context file the
// Agent's shell can read carries no bearer, and a transcript echoing the live bearer is redacted
// at the Session message writer.
describe('Session MCP loopback transport (Windows)', () => {
  it('offers the authenticated HTTP registration to native Codex and keeps relay-only registrations on stdio', async () => {
    const handleUpgrade: Parameters<typeof registerSessionMcpEndpointSession>[1]['handleUpgrade'] =
      (_request, socket) => socket.destroy();
    const http = await registerSessionMcpEndpointSession(undefined, {
      holderScope: {},
      handleUpgrade,
      handleRequest: (_request, response) => response.writeHead(204).end(),
    });
    try {
      const relay = await registerSessionMcpEndpointSession(undefined, { holderScope: {}, handleUpgrade });
      try {
        const { mcpConfig, processOverrides } = buildCodexAppServerConfigOverrides({
          happier: resolveHappierMcpServerConfig(http),
          managed: resolveHappierMcpServerConfig(relay),
        });
        expect(mcpConfig['mcp_servers.happier.url']).toBe(http.url);
        expect(mcpConfig['mcp_servers.happier.command']).toBeUndefined();
        expect(mcpConfig['mcp_servers.happier.args']).toBeUndefined();
        expect(mcpConfig['mcp_servers.happier.env']).toBeUndefined();
        expect(mcpConfig['mcp_servers.happier.required']).toBe(true);
        expect(mcpConfig['mcp_servers.happier__managed.url']).toBeUndefined();
        expect(mcpConfig['mcp_servers.happier__managed.args']).toEqual(['mcp-relay']);
        if (!http.url || !http.localContext) throw new Error('missing live HTTP registration');
        const headers = mcpConfig['mcp_servers.happier.http_headers'];
        if (!headers || typeof headers !== 'object' || !('Authorization' in headers) || typeof headers.Authorization !== 'string') {
          throw new Error('missing native MCP HTTP authorization');
        }
        const { Authorization } = headers;
        const { url, localContext } = http;
        expect(processOverrides.some(arg => arg.includes(localContext.bearerToken))).toBe(false);
        expect((await fetch(url, { method: 'POST' })).status).toBe(401);
        const request = () => fetch(url, { method: 'POST', headers: { Authorization, Connection: 'close' } });
        expect((await request()).status).toBe(204);
        await http.retire();
        expect((await request()).status).toBe(401);
      } finally { await relay.retire(); }
    } finally { await http.retire(); }
  });

  it('keeps its bearer out of the Agent context and out of transcripts', async () => {
    const transport = await prepareSessionMcpLoopbackTransport();
    const server = createServer((_request, response) => {
      response.end();
    });
    await transport.listen(server);
    const context = transport.localContext;
    if (!context || !('url' in context) || !transport.contextFilePath)
      throw new Error('missing loopback context');
    try {
      const visible = await readFile(transport.contextFilePath, 'utf8');
      expect(JSON.parse(visible)).toEqual({ v: 1, url: context.url });
      expect(visible.includes(context.bearerToken)).toBe(false);

      const payload = buildOutboundSessionMessagePayload(
        { mode: 'plain', ctx: null },
        {
          role: 'agent',
          content: {
            type: 'tool-call',
            input: {
              command: `curl -H "Authorization: Bearer ${context.bearerToken}"`,
            },
          },
        },
      );
      expect(JSON.stringify(payload).includes(context.bearerToken)).toBe(false);
      expect(payload).toMatchObject({
        t: 'plain',
        v: { role: 'agent', content: { type: 'tool-call' } },
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await transport.retire();
    }
  });
});
