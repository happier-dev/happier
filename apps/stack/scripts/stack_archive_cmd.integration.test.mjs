// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNodeCapture } from './testkit/stack_script_command_testkit.mjs';
import { createStackArchiveFixture } from './testkit/stack_archive_command_testkit.mjs';
import { pickNextFreeTcpPort } from './utils/net/ports.mjs';
import { selectStackServicePortOnHost } from './utils/stack/runtime_ports.mjs';

test('hstack stack archive moves the stack and archives its referenced worktrees', async (t) => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = dirname(scriptsDir);
  const fixture = await createStackArchiveFixture(t, { stackName: 'exp-test', worktreeSlug: 'archived-by-stack' });

  const reservationDir = join(fixture.storageDir, '.service-port-reservations');
  const startPort = await pickNextFreeTcpPort(44000);
  const select = (stackName, options = {}) => selectStackServicePortOnHost({
    reservationDir, stackName, startPort, ...options,
  });
  const neighbor = `${fixture.stackName}-peer`;
  assert.equal(await select(fixture.stackName), startPort);
  const servicePort = await select(fixture.stackName, { service: 'expo', startPort: startPort + 1 });
  const neighborPort = await select(neighbor);
  assert.notEqual(neighborPort, startPort);
  assert.notEqual(neighborPort, servicePort);

  const listener = createServer();
  t.after(() => listener.close());
  listener.listen(servicePort, '127.0.0.1');
  await once(listener, 'listening');

  const date = '2000-01-04';
  const nodeEnv = { ...fixture.baseEnv, PATH: '' };
  const res = await runNodeCapture([join(rootDir, 'scripts', 'stack.mjs'), 'archive', fixture.stackName, `--date=${date}`, '--json'], {
    cwd: rootDir,
    env: nodeEnv,
  });
  assert.equal(res.code, 0, `expected stack archive exit 0\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, true, `expected ok=true JSON output\n${res.stdout}`);

  const archivedStackDir = join(fixture.storageDir, '.archived', date, fixture.stackName);
  assert.equal(parsed.archivedStackDir, archivedStackDir, `expected archivedStackDir in JSON output\n${res.stdout}`);
  await stat(join(archivedStackDir, 'env'));

  assert.equal(await select('replacement'), startPort, 'archive releases the canonical reservation');
  assert.notEqual(await select('replacement', { service: 'expo', startPort: servicePort }), servicePort,
    'an existing listener still prevents reuse');
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  assert.equal(await select('replacement', { service: 'expo', startPort: servicePort }), servicePort,
    'the archived Stack no longer reserves its former service port');
  assert.notEqual(await select('another-stack', { service: 'expo', startPort: neighborPort }), neighborPort,
    'archive preserves another Stack’s unbound reservation');

  const archivedWorktreeDir = join(fixture.workspaceDir, 'archive', 'worktrees', date, 'pr', 'archived-by-stack');
  const gitStat = await stat(join(archivedWorktreeDir, '.git'));
  assert.ok(gitStat.isDirectory(), 'expected archived worktree to be detached (standalone .git dir)');
});
