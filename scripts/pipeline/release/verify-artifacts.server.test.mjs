import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { smokeTestArchive } from './verify-artifacts.mjs';

const receipt = (port, nonce = 'process.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE') => `
  fs.writeFileSync(process.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH,
    JSON.stringify({ nonce: ${nonce}, pid: process.pid, host: '127.0.0.1', port: ${port} }));`;
const listen = (status, afterwards) => `
  const server = require('node:http').createServer((request, response) => {
    response.statusCode = request.url === '/ready' ? ${status} : 404;
    response.end('{}');
  });
  server.listen(0, '127.0.0.1', () => {${afterwards}});`;

async function startServerArchive(body, timeoutMs) {
  const root = await mkdtemp(join(tmpdir(), 'happier-server-smoke-test-'));
  const before = process.env.HAPPIER_RELEASE_SERVER_SMOKE_TIMEOUT_MS;
  process.env.HAPPIER_RELEASE_SERVER_SMOKE_TIMEOUT_MS = String(timeoutMs);
  try {
    const stem = `happier-server-v0.3.0-alpha.1-${process.platform}-${process.arch}`;
    await mkdir(join(root, stem));
    await writeFile(join(root, stem, 'happier-server'), `#!${process.execPath}\nconst fs = require('node:fs');${body}\n`, { mode: 0o755 });
    const archivePath = join(root, `${stem}.tar.gz`);
    execFileSync('tar', ['-czf', archivePath, '-C', root, stem]);
    await smokeTestArchive({ archivePath });
  } finally {
    if (before === undefined) delete process.env.HAPPIER_RELEASE_SERVER_SMOKE_TIMEOUT_MS;
    else process.env.HAPPIER_RELEASE_SERVER_SMOKE_TIMEOUT_MS = before;
    await rm(root, { recursive: true, force: true });
  }
}

const unix = { skip: process.platform === 'win32' && 'the stand-in is a script with an interpreter line' };

test('a Server that starts and answers passes without waiting for the time limit', unix, async () => {
  const started = Date.now();
  await startServerArchive(listen(200, receipt('server.address().port')), 60_000);
  assert.ok(Date.now() - started < 30_000);
});

for (const [name, body] of [
  ['only stays alive', 'setInterval(() => {}, 1000);'],
  ['listens but is still working on its database', listen(200, '')],
  ['says it is ready but does not answer', `${receipt(1)}setInterval(() => {}, 1000);`],
  ['answers that its database is not ready', listen(503, receipt('server.address().port'))],
  ['shows the receipt of another start', listen(200, receipt('server.address().port', "'another start'"))],
]) {
  test(`a Server that ${name} is refused`, unix, async () => {
    await assert.rejects(startServerArchive(body, 2_000), /server did not become reachable/u);
  });
}

test('a Server that ends before it answers is refused with its output', unix, async () => {
  await assert.rejects(startServerArchive("console.error('migration failed'); process.exit(3);", 20_000), /migration failed/u);
});
