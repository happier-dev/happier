import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import {
  McpSubscriptionAcknowledgedNotificationSchema,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { WAIT_ACTION_SPECS } from '@happier-dev/protocol/actions/specs/wait';
import { createMcpWatchSession, registerMcpWatchSubscriptions } from './watchSubscriptions';
import { serveMcpStdio } from '@/mcp/sdk/protocolBoundary';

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

  it('subscribes and unsubscribes multiple URIs concurrently', async () => {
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

    const client = new Client({ name: 'w69-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const serving = serveMcpStdio(() => server, { transport: a });
    await client.connect(b);

    try {
      let acknowledged = false;

      client.setNotificationHandler('notifications/subscriptions/acknowledged', { params: McpSubscriptionAcknowledgedNotificationSchema.shape.params }, () => {
        acknowledged = true;
      });
      const uris = ['s1', 's2', 's3', 's4'].map(encodeWatchUri);
      const listenAbort = new AbortController();
      const listenPromise = client.request(
        {
          method: 'subscriptions/listen',
          params: { notifications: { resourceSubscriptions: uris, toolsListChanged: true } },
        },
        z.looseObject({}),
        { signal: listenAbort.signal },
      );
      listenPromise.catch(() => undefined);
      await expect.poll(() => acknowledged).toBe(true);
      // Before fix: 4 URIs subscribed serially (peakBaselines === 1).
      // After fix: all 4 URIs subscribe concurrently (peakBaselines === 4).
      expect(peakBaselines).toBe(4);

      listenAbort.abort();
      await expect.poll(() => peakAborts).toBe(4);
      // Before fix: 4 URIs unsubscribed serially (peakAborts === 1).
      // After fix: all 4 URIs unsubscribe concurrently (peakAborts === 4).
      expect(peakAborts).toBe(4);

    } finally {
      await session.close();
      await client.close();
      await serving.close();
    }
  });
});
