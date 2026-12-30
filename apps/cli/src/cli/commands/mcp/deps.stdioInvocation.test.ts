import { PassThrough } from 'node:stream';
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { McpServer, ReadBuffer, serializeMessage } from "@modelcontextprotocol/server";
import type { Transport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { describe, expect, it } from 'vitest';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { resolveCliApiTokenForSdk, withCliApiToken } from '@/auth/cliApiToken';

import { connectMcpStdioTransport } from './deps';

const bearer = `hap_v1_123e4567-e89b-42d3-a456-426614174000_${'A'.repeat(43)}`;
const credential = formatAccountApiTokenCredentialV1({
  bearer,
  wrappingSecret: encodeBase64(new Uint8Array(32).fill(7), 'base64url'),
  serverIdentityId: 'srv_sdk',
  accountId: 'account-1',
  contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=',
});

describe('mcp serve stdio connection', () => {
  it('keeps the admitted encryption-capable API Token for tool calls that arrive after startup', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const server = new McpServer({ name: 'invocation-probe', version: '1' });
    // The tool reports what an in-process SDK call would receive for this bearer.
    server.registerTool('probe', { description: 'probe' }, async () => ({
      content: [
        {
          type: 'text',
          text:
            resolveCliApiTokenForSdk(bearer, {}) === credential
              ? 'compound'
              : 'bearer-only',
        },
      ],
    }));
    // Dispatch admits the token, starts the server, and returns; stdin events arrive later.
    let closed = false;
    const connected = await withCliApiToken(credential, async () => await connectMcpStdioTransport(
      () => server,
      new StdioServerTransport(stdin, stdout),
    ));
    void connected.closed.then(() => { closed = true; });
    const readBuffer = new ReadBuffer();
    const client = new Client({
      name: 'invocation-probe-client',
      version: '1',
    });
    const transport: Transport = {
      async start() {
        stdout.on('data', (chunk) => {
          readBuffer.append(chunk);
          let message;
          while ((message = readBuffer.readMessage()) !== null)
            transport.onmessage?.(message);
        });
      },
      async send(message) {
        stdin.write(serializeMessage(message));
      },
      async close() {
        stdout.removeAllListeners('data');
        readBuffer.clear();
        transport.onclose?.();
      },
    };
    try {
      await client.connect(transport);
      const result = await client.callTool({ name: 'probe', arguments: {} });
      expect(result.content).toEqual([{ type: 'text', text: 'compound' }]);
      // The Home connection is held until the other program ends the stream.
      expect(closed).toBe(false);
      stdin.end();
      await connected.closed;
    } finally {
      await client.close();
      await server.close();
      stdin.destroy();
      stdout.destroy();
    }
  });
});
