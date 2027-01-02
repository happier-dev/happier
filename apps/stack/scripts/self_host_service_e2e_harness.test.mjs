import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { extractBinaryFromArtifact, run, stageExtractedBinaryPayload, waitForHealth } from './self_host_service_e2e_harness.mjs';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';

test('self-host staging retains the extracted Windows launcher beside HStack', async (t) => {
  const fixture = await createTempFixture(t);
  const payloadDir = fixture.path('payload');
  const binDir = fixture.path('bin');
  await mkdir(payloadDir);
  await mkdir(binDir);
  await writeFile(join(payloadDir, 'hstack.exe'), 'fixture HStack');
  await writeFile(join(payloadDir, 'happier-service-launcher.exe'), 'fixture launcher');
  const artifactPath = fixture.path('hstack.tar.gz');
  run('tar', ['-czf', artifactPath, '-C', fixture.root, 'payload']);

  const extracted = await extractBinaryFromArtifact({ artifactPath, binaryName: 'hstack.exe' });
  t.after(() => rm(extracted.extractDir, { recursive: true, force: true }));
  const stagedBinaryPath = await stageExtractedBinaryPayload(extracted.binaryPath, binDir);

  assert.equal(stagedBinaryPath, join(binDir, 'hstack.exe'));
  assert.equal(await readFile(stagedBinaryPath, 'utf8'), 'fixture HStack');
  assert.equal(await readFile(join(binDir, 'happier-service-launcher.exe'), 'utf8'), 'fixture launcher');
});

test('waitForHealth accepts the liveness answer of the Server and no other', async (t) => {
  const answers = [{ code: 503, status: 'error', reason: 'shutting_down' }, { code: 200, status: 'ok' }];
  const server = createServer((_request, response) => {
    const { code, ...payload } = answers.length > 1 ? answers.shift() : answers[0];
    response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify({ ...payload, service: 'happier-server' }));
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => server.close());

  assert.equal(await waitForHealth(`http://127.0.0.1:${server.address().port}/health`, 10_000), true);
  assert.equal(answers.length, 1, 'the answer of a stopping Server does not count');
});
