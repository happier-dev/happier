import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { resolveBorrowedExpoRuntime } from './borrowed_expo.mjs';

test('controller borrowers find the exact Expo install through its published target forward', async t => {
  const fixture = await createTempFixture(t);
  const stackName = 'repo-dev-fixture';
  const baseDir = fixture.path(stackName);
  await mkdir(baseDir);
  const metro = createServer((_req, res) => res.end('packager-status:running'));
  metro.listen(0, '127.0.0.1');
  await once(metro, 'listening');
  t.after(() => new Promise(resolve => metro.close(resolve)));
  const port = metro.address().port;
  const pinnedSource = { revision: 'a'.repeat(40), installIdentity: 'exact-install' };
  await writeFile(fixture.path(stackName, 'stack.runtime.json'), JSON.stringify({
    placement: { expo: 'nl3' },
    expo: { status: 'ready', webEnabled: true, webPort: port, pinnedSource },
    remoteTargets: { nl3: { services: { server: true }, serviceStatus: { server: 'running' } } },
  }));
  const result = await resolveBorrowedExpoRuntime({
    rootDir: process.cwd(), producerStackName: stackName,
    env: { HAPPIER_STACK_STORAGE_DIR: fixture.root },
  });
  assert.equal(result.running, true);
  assert.equal(result.remoteTarget, 'nl3');
  assert.equal(result.port, port);
  assert.deepEqual(result.pinnedSource, pinnedSource);
});
