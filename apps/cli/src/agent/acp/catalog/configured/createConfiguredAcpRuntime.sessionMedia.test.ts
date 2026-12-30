import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createMessageBufferFixture, createSessionProviderInputConsumerFixture } from '@/testkit/backends/catalogAcpRuntime';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createConfiguredAcpRuntime } from './createConfiguredAcpRuntime';
import { resolveConfiguredAcpBackendFromAccountSettings } from './resolveConfiguredAcpBackendFromAccountSettings';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** Answers a prompt with one text chunk and one standard ACP image chunk. */
function writeImageAgent(dir: string): string {
  return writeAcpTestAgentScript({
    dir,
    fileName: 'configured-acp-session-media.mjs',
    source: `
      import readline from 'node:readline';
      const rl = readline.createInterface({ input: process.stdin });
      const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
      const sessionId = 'configured-session-1';
      const say = (content) => send({
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content } },
      });
      rl.on('line', (line) => {
        const request = JSON.parse(line);
        if (request.method === 'initialize') {
          send({ id: request.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: {} } });
        } else if (request.method === 'session/new') {
          send({ id: request.id, result: { sessionId } });
        } else if (request.method === 'session/prompt') {
          say({ type: 'text', text: 'Here is the chart.' });
          say({ type: 'image', mimeType: 'image/png', data: '${PNG_BASE64}' });
          send({ id: request.id, result: { stopReason: 'end_turn' } });
        } else if (request.id !== undefined) {
          send({ id: request.id, result: {} });
        }
      });
    `,
  });
}

type CommittedRow = Readonly<{ body: Record<string, unknown>; meta?: Record<string, unknown> }>;

/** Runs one turn against the image agent and returns the assistant row it committed last. */
async function runImageTurn(dir: string): Promise<CommittedRow | undefined> {
  const backend = resolveConfiguredAcpBackendFromAccountSettings({
    acpCatalogSettingsV1: {
      v: 2,
      backends: [{
        id: 'review-bot',
        name: 'review-bot',
        title: 'Review Bot',
        command: process.execPath,
        args: [writeImageAgent(dir)],
        capabilities: {},
        createdAt: 1,
        updatedAt: 1,
      }],
    },
  }, 'review-bot');
  if (!backend) throw new Error('configured backend did not resolve');

  const rows: CommittedRow[] = [];
  const runtime = createConfiguredAcpRuntime({
    backend,
    loggerLabel: 'ConfiguredAcpTest',
    directory: dir,
    session: createMutableApiSessionClientFixture<Record<string, unknown>>({
      metadata: {},
      overrides: {
        sendAgentMessageCommitted: async (_provider, body, opts) => {
          rows.push({ body: body as Record<string, unknown>, meta: opts.meta });
        },
      },
    }),
    messageBuffer: createMessageBufferFixture(),
    mcpServers: {},
    permissionHandler: createApprovedPermissionHandler(),
    launchEnv: {},
    onThinkingChange: () => {},
    providerInputConsumer: createSessionProviderInputConsumerFixture(),
  });
  try {
    runtime.beginTurn();
    await runtime.startOrLoad({});
    await runtime.sendPrompt('draw a chart');
    await runtime.flushTurn();
  } finally {
    await runtime.reset();
  }
  return rows.filter((row) => row.body.type === 'message').at(-1);
}

describe('createConfiguredAcpRuntime session media', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('saves an image the agent sends and attaches it to the assistant row', async () => {
    vi.stubEnv('HAPPIER_TRANSCRIPT_STORAGE', 'persisted');
    await withTempDir('happier-configured-acp-media-', async (dir) => {
      const row = await runImageTurn(dir);

      expect(row).toMatchObject({
        body: { type: 'message', message: 'Here is the chart.' },
        meta: {
          happier: {
            kind: 'session_media.v1',
            payload: { media: [{ mediaKind: 'image', mimeType: 'image/png', origin: { source: 'acp-content' } }] },
          },
        },
      });
      const { happier } = row?.meta as { happier: { payload: { media: { path: string }[] } } };
      const saved = await readFile(resolve(dir, happier.payload.media[0]!.path));
      expect(saved.toString('base64')).toBe(PNG_BASE64);
    });
  }, 20_000);

  it.each(['direct', ' DIRECT '])('saves no image when the session uses direct transcript storage (%j)', async (storage) => {
    vi.stubEnv('HAPPIER_TRANSCRIPT_STORAGE', storage);
    await withTempDir('happier-configured-acp-media-', async (dir) => {
      const row = await runImageTurn(dir);

      expect(row?.body).toMatchObject({ type: 'message', message: 'Here is the chart.' });
      expect(JSON.stringify(row?.meta ?? {})).not.toContain('session_media.v1');
    });
  }, 20_000);
});
