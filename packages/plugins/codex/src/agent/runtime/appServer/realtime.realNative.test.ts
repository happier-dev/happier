import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { describe, expect, it, vi } from 'vitest';
import { createStablePluginExecService } from '../../../../../../../apps/cli/src/plugins/runtime/invocation/services/exec';
import { createCodexNativeAppServerClient } from './client.js';
import { createCodexAppServerRealtimeConversation } from './realtime.js';

const nativeBinary = process.env.HAPPIER_CODEX_NATIVE_TEST_BIN;
const offer = { transport: { kind: 'webrtc', offerSdp: 'v=offer\r\n' } } as const;
const normalBlocks = ['  S30_FIRST_ANSWER_GUIDANCE\nKeep this line.  ', 'Café notes 🧭'];
const oversizedBlocks = [...normalBlocks, `Retain the start of this document.\n${'🧭漢é'.repeat(5_000)}`, 'S30_OMITTED_TAIL'];

describe.skipIf(!nativeBinary || process.platform === 'win32')('real native Codex Realtime startup', () => {
  it.each(['first-answer guidance', 'oversized Unicode guidance', 'retry after a startup failure'] as const)('delivers %s through loopback', async (scenario) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-realtime-start-'));
    const codexHome = join(root, 'codex');
    const workspace = join(root, 'workspace');
    const calls: FormData[] = [];
    const unexpected: string[] = [];
    const http = createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/live') {
        unexpected.push(request.url ?? '');
        response.writeHead(403).end();
        return;
      }
      const body: Buffer[] = [];
      for await (const chunk of request) body.push(Buffer.from(chunk));
      const form = await new Response(Buffer.concat(body), {
        headers: { 'content-type': request.headers['content-type'] ?? '' },
      }).formData();
      calls.push(form);
      if (scenario === 'retry after a startup failure' && calls.length === 1) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(
          JSON.stringify({ error: { message: 'S30 first call refused' } }),
        );
        return;
      }
      response.writeHead(200, { location: '/v1/live/rtc_s30' }).end('v=answer\r\n');
    });
    // Block background native requests at the loopback proxy without opening a tunnel.
    http.on('connect', (_request, socket) => {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
    const sideband = new WebSocketServer({ noServer: true });
    http.on('upgrade', (request, socket, head) => {
      if (request.url === '/v1/live/rtc_s30') {
        sideband.handleUpgrade(request, socket, head, () => undefined);
      } else {
        unexpected.push(request.url ?? '');
        socket.destroy();
      }
    });
    http.listen(0, '127.0.0.1');
    let client: Awaited<ReturnType<typeof createCodexNativeAppServerClient>> | undefined;
    try {
      await once(http, 'listening');
      const address = http.address();
      if (!address || typeof address === 'string') throw new Error('Loopback service unavailable');
      const url = `http://127.0.0.1:${address.port}`;
      await Promise.all([mkdir(codexHome), mkdir(workspace)]);
      await writeFile(join(codexHome, 'config.toml'), [
        'check_for_update_on_startup = false',
        'cli_auth_credentials_store = "file"',
        'cloud.skills.enabled = false',
        'model_provider = "loopback"',
        `experimental_realtime_webrtc_call_base_url = "${url}/v1"`,
        `experimental_realtime_ws_base_url = "${url}"`,
        'experimental_realtime_ws_startup_context = "Native startup context"',
        '[model_providers.loopback]',
        'name = "Loopback"',
        `base_url = "${url}/v1"`,
        'wire_api = "responses"',
        'requires_openai_auth = false',
        '[realtime]',
        'type = "conversational"',
      ].join('\n'));
      const environment = {
        PATH: '/usr/bin:/bin', HOME: root, CODEX_HOME: codexHome, OTEL_SDK_DISABLED: 'true',
        HTTP_PROXY: url, HTTPS_PROXY: url, ALL_PROXY: url, NO_PROXY: '127.0.0.1,localhost',
        http_proxy: url, https_proxy: url, no_proxy: '127.0.0.1,localhost',
      };
      const exec = createStablePluginExecService({
        environment, signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        resolveExecutable: async () => ({ command: nativeBinary! }), resolvePath: async () => workspace,
        systemTools: { resolve: async ({ toolId }) => ({
          toolId, grantId: toolId, displayName: toolId, source: 'system',
          executablePath: nativeBinary!, launch: { executablePath: nativeBinary! },
        }) },
      });
      const nativeClient = await createCodexNativeAppServerClient({ exec, cwd: workspace, processEnv: environment });
      client = nativeClient;
      expect(nativeClient.launchFeatures.nativeVersion).toBe('0.177.3');
      const thread = await nativeClient.request('thread/start', { cwd: workspace }) as { thread: { id: string } };
      const conversation = createCodexAppServerRealtimeConversation({
        getClient: async () => nativeClient,
        getThreadId: () => thread.thread.id,
        isDisposed: () => false,
      });
      if (scenario === 'retry after a startup failure') {
        // A transport failure delivering Stop must preserve the real provider's first error.
        const request = nativeClient.request.bind(nativeClient);
        vi.spyOn(nativeClient, 'request').mockImplementation(async (method, params, options) => {
          if (method === 'thread/realtime/stop') throw new Error('S30 cleanup transport unavailable');
          return await request(method, params, options);
        });
        const first = await conversation.start(offer);
        expect(first).toMatchObject({ status: 'failed', diagnostic: { code: 'codex_realtime_upstream_error' } });
      }
      const blocks = scenario === 'oversized Unicode guidance' ? oversizedBlocks : normalBlocks;
      const result = await conversation.start({ ...offer, systemAppendBlocks: blocks });
      expect(result).toMatchObject({ status: 'started', transport: { answerSdp: 'v=answer\r\n' } });
      expect(calls).toHaveLength(scenario === 'retry after a startup failure' ? 2 : 1);
      const part = calls.at(-1)?.get('session');
      if (typeof part !== 'string') throw new Error('Missing multipart session');
      const session = JSON.parse(part);
      expect(session.instructions).toContain('Native startup context');
      expect(session.initial_items).toEqual([
        expect.objectContaining({ role: 'developer', content: [
          expect.objectContaining({ text: expect.any(String) }),
        ] }),
      ]);
      const text: string = session.initial_items[0].content[0].text;
      const approvalStart = '\n\nWhen a pending request needs a decision';
      const approvalIndex = text.indexOf(approvalStart);
      expect(approvalIndex).toBeGreaterThan(0);
      expect(text.slice(approvalIndex)).toContain('cannot approve or deny requests');
      expect(text).toMatch(/report an outcome only when canonical request state shows it\.$/u);
      const context = text.slice(0, approvalIndex);
      if (scenario === 'oversized Unicode guidance') {
        const noticeIndex = context.lastIndexOf('\n\n');
        const prefix = context.slice(0, noticeIndex);
        const notice = context.slice(noticeIndex + 2);
        expect(notice).toMatch(/the rest of the voice prompt was left out/i);
        expect(prefix.startsWith(`${normalBlocks.join('\n\n')}\n\nRetain the start of this document.\n🧭漢é`)).toBe(true);
        expect(oversizedBlocks.join('\n\n').startsWith(prefix)).toBe(true);
        expect(prefix).not.toContain('S30_OMITTED_TAIL');
        expect(prefix).not.toContain('\uFFFD');
        // Codex accepts up to 32,768 UTF-8 bytes here. Each code point adds at most 4 bytes.
        expect(Buffer.byteLength(text, 'utf8')).toBeGreaterThan(32_768 - 4);
      } else {
        expect(context).toBe(normalBlocks.join('\n\n'));
      }
      expect(unexpected).toEqual([]);
    } finally {
      await client?.dispose();
      for (const socket of sideband.clients) socket.terminate();
      sideband.close();
      http.closeAllConnections();
      await new Promise<void>(resolve => http.close(() => resolve()));
      await rm(root, { force: true, recursive: true });
    }
  }, 30_000);
});
