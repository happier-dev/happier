import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createHttpExchange } from './undiciHttp.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SDK_INDEX_SOURCE_URL = new URL('../index.ts', import.meta.url).href;
const TEST_TOKEN = 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('undiciHttp lazy import cost contract', () => {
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
});
