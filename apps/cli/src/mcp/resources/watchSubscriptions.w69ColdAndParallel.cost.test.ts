import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  MCP_RESULT_TYPE_COMPLETE,
  McpSubscriptionsListenRequestSchema,
  McpSubscriptionsUnlistenRequestSchema,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { WAIT_ACTION_SPECS } from '@happier-dev/protocol/actions/specs/wait';
import { createMcpWatchSession, registerMcpWatchSubscriptions } from './watchSubscriptions';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function encodeWatchUri(sessionId: string): string {
  const input = { target: { kind: 'session', serverId: 'home', sessionId }, condition: { kind: 'terminal' } };
  return 'happier://watch/' + Buffer.from(JSON.stringify(input)).toString('base64url');
}

describe('W69 watchSubscriptions cold-import cut & parallel subscription cost contract', () => {
  it('does not statically import @happier-dev/protocol/actions/actionSpecs', () => {
    const src = readFileSync(resolve(import.meta.dirname, 'watchSubscriptions.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]@happier-dev\/protocol\/actions\/actionSpecs['"]/);
    expect(WAIT_ACTION_SPECS[0].description.length).toBeGreaterThan(20);
  });

  it('subscribes and unsubscribes multiple URIs concurrently and fans out list-changed notifications concurrently', async () => {
    let activeBaselines = 0;
    let peakBaselines = 0;
    let activeAborts = 0;
    let peakAborts = 0;

    const server = new McpServer({ name: 'w69-watch', version: '1' }, { capabilities: { resources: { subscribe: true } } });
    const session = createMcpWatchSession();
    registerMcpWatchSubscriptions({
      server,
      session,
      defaultSessionId: 's0',
      execute: async (_toolName, args, _defaultSessionId, extra) => {
        activeBaselines += 1;
        peakBaselines = Math.max(peakBaselines, activeBaselines);
        await delay(25);
        activeBaselines -= 1;
        const input = (args as { input: { target: { sessionId: string } } }).input;
        await extra?.onWaitSnapshot?.({ sessionId: input.target.sessionId, ok: true });
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            activeAborts += 1;
            peakAborts = Math.max(peakAborts, activeAborts);
            void delay(20).then(() => {
              activeAborts -= 1;
              resolve();
            });
          };
          if (extra?.signal?.aborted) onAbort();
          else extra?.signal?.addEventListener('abort', onAbort, { once: true });
        });
        return { ok: true, result: {} };
      },
    });

    const client = new Client({ name: 'w69-client', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);

    try {
      const uris = ['s1', 's2', 's3', 's4'].map(encodeWatchUri);
      const listenRes = await client.request(
        {
          method: 'subscriptions/listen',
          params: { notifications: { resourceSubscriptions: uris, toolsListChanged: true } },
        } as unknown as Parameters<Client['request']>[0],
        McpSubscriptionsListenRequestSchema.shape ? (await import('zod/v4')).z.any() : (await import('zod')).z.any(),
      );
      expect((listenRes as { resultType?: string }).resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
      // Before fix: 4 URIs subscribed serially (peakBaselines === 1).
      // After fix: all 4 URIs subscribe concurrently (peakBaselines === 4).
      expect(peakBaselines).toBe(4);

      const unlistenRes = await client.request(
        {
          method: 'subscriptions/unlisten',
          params: { notifications: { resourceSubscriptions: uris } },
        } as unknown as Parameters<Client['request']>[0],
        McpSubscriptionsUnlistenRequestSchema.shape ? (await import('zod/v4')).z.any() : (await import('zod')).z.any(),
      );
      expect((unlistenRes as { resultType?: string }).resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
      // Before fix: 4 URIs unsubscribed serially (peakAborts === 1).
      // After fix: all 4 URIs unsubscribe concurrently (peakAborts === 4).
      expect(peakAborts).toBe(4);

      let notifyActive = 0;
      let notifyPeak = 0;
      const notifySession = createMcpWatchSession(undefined, async () => {
        notifyActive += 1;
        notifyPeak = Math.max(notifyPeak, notifyActive);
        await delay(20);
        notifyActive -= 1;
      });
      for (const id of ['sub-1', 'sub-2', 'sub-3', 'sub-4']) {
        notifySession.subscriptionListChanged?.set(id, { toolsListChanged: true });
      }
      await notifySession.notifyListChanged?.('tools');
      // Before fix: serial for-of await (notifyPeak === 1).
      // After fix: parallel fan-out (notifyPeak === 4).
      expect(notifyPeak).toBe(4);
    } finally {
      await session.close();
      await client.close();
      await server.close();
    }
  });
});
