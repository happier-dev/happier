import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

import { createHttpExchange } from './undiciHttp.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SDK_INDEX_SOURCE_URL = new URL('../index.ts', import.meta.url).href;
const TEST_TOKEN = 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('Undici HTTP exchange on Node', () => {
  it('decodes gzip and closes when Undici is loaded from a split ESM chunk', async () => {
    const output = await mkdtemp(join(tmpdir(), 'happier-sdk-undici-chunk-'));
    try {
      await build({
        entryPoints: [fileURLToPath(new URL('./undiciHttp.ts', import.meta.url))],
        outdir: output,
        outExtension: { '.js': '.mjs' },
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'node',
        banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
      });
      const code = [
        'import { createServer } from "node:http";',
        'import { gzipSync } from "node:zlib";',
        'import { createHttpExchange } from "./undiciHttp.mjs";',
        'const server = createServer((_request, reply) => {',
        '  reply.setHeader("content-encoding", "gzip");',
        '  reply.end(gzipSync("sdk-loopback"));',
        '});',
        'await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));',
        'const exchange = createHttpExchange();',
        'try {',
        '  const url = new URL("http://127.0.0.1:" + server.address().port + "/probe");',
        '  const response = await exchange.request(url, { method: "GET", headers: {} });',
        '  console.log(JSON.stringify({ status: response.statusCode, body: await response.body.text() }));',
        '} finally {',
        '  try { await exchange.close(); } finally { server.close(); }',
        '}',
      ].join('\n');
      const observed = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
        cwd: output, encoding: 'utf8',
      });
      expect(JSON.parse(observed)).toEqual({ status: 200, body: 'sdk-loopback' });
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  });

  it('does not load undici at SDK module import or when connect() is closed without issuing a request', () => {
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ load(url, context, nextLoad) { loaded.push(url); return nextLoad(url, context); } });',
      `const { connect } = await import(${JSON.stringify(SDK_INDEX_SOURCE_URL)});`,
      'const loadedAtImport = loaded.filter(u => u.includes("/undici/")).length;',
      `const client = connect({ endpoint: "http://127.0.0.1:1", token: ${JSON.stringify(TEST_TOKEN)} });`,
      'await client.close();',
      'const loadedAfterIdleClose = loaded.filter(u => u.includes("/undici/")).length;',
      'console.log(JSON.stringify({ loadedAtImport, loadedAfterIdleClose }));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as {
      loadedAtImport: number;
      loadedAfterIdleClose: number;
    };
    expect(report).toEqual({ loadedAtImport: 0, loadedAfterIdleClose: 0 });
  }, 60_000);

  it('loads undici on first request and closes the shared Agent cleanly', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const exchange = createHttpExchange();
    try {
      const response = await exchange.request(new URL(`http://127.0.0.1:${port}/ping`), {
        method: 'GET',
        headers: {},
      });
      expect(response.statusCode).toBe(200);
      const chunks: Buffer[] = [];
      for await (const chunk of response.body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      expect(JSON.parse(Buffer.concat(chunks).toString('utf8'))).toEqual({ ok: true });
    } finally {
      await exchange.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it.each(['abort', 'close'] as const)('settles an unfinished gzip body on %s', async (ending) => {
    const payload = Buffer.from('first streamed chunk');
    const compressed = gzipSync(payload);
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': compressed.length });
      response.write(compressed.subarray(0, -8)); // Hold back the gzip footer so the body remains open.
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');

    const exchange = createHttpExchange();
    const controller = new AbortController();
    try {
      const response = await exchange.request(new URL(`http://127.0.0.1:${address.port}/stream`), {
        method: 'GET', headers: {}, signal: controller.signal,
      });
      const body = response.body[Symbol.asyncIterator]();
      expect(await body.next()).toEqual({ done: false, value: payload });

      if (ending === 'abort') {
        const reason = new Error('Canceled by the caller');
        const failed = expect(body.next()).rejects.toBe(reason);
        controller.abort(reason);
        await failed;
      } else {
        const failed = expect(body.next()).rejects.toBeInstanceOf(Error);
        await Promise.all([failed, exchange.close()]);
      }
    } finally {
      await exchange.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
