// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { pickNextFreeTcpPort } from '../utils/net/ports.mjs';
import { isPidAlive } from '../utils/proc/pids.mjs';
import { SOURCE_GUEST_PACKAGE_ENV, SOURCE_GUEST_PACKAGE_WORKER, sourceGuestPackageWorkerArgs } from './source_guest_package.mjs';

/** A Home that can't build: its package input names a source tree that doesn't exist. */
async function startHome(t, { listens }) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-guest-package-' });
  const entry = fixture.path('home.mjs');
  await writeFile(entry, `
    import { createServer } from 'node:http';
    import { publishSourceGuestPackage } from ${JSON.stringify(pathToFileURL(SOURCE_GUEST_PACKAGE_WORKER).href)};
    publishSourceGuestPackage({ homeEnvModule: null });
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
    });
    if (${listens}) server.listen(Number(process.env.PORT), '127.0.0.1');
    else setInterval(() => {}, 60_000);
  `);
  const port = await pickNextFreeTcpPort(42_000);
  const missing = fixture.path('missing-tree');
  const pidPath = fixture.path('worker-pid.mjs');
  await writeFile(pidPath, "console.error('worker pid ' + process.pid);");
  const home = spawn(process.execPath, [entry], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(port),
    [SOURCE_GUEST_PACKAGE_ENV]: JSON.stringify({ cwd: fixture.root, env: {},
      args: ['--import', pathToFileURL(pidPath).href, SOURCE_GUEST_PACKAGE_WORKER,
        ...sourceGuestPackageWorkerArgs({ repoDir: missing, sourceRepoDir: missing, targets: [] })] }) } });
  t.after(async () => { if (home.exitCode === null && home.signalCode === null) { home.kill('SIGKILL'); await once(home, 'exit'); } });
  return { home, url: `http://127.0.0.1:${port}`, lines: createInterface({ input: home.stderr }) };
}

test('a guest package that fails to build names its cause and leaves the Home serving', async t => {
  const { home, url, lines } = await startHome(t, { listens: true });
  let failure;
  for await (const line of lines) if (line.startsWith('[guest-package] failed')) { failure = line; break; }
  assert.match(failure, /ENOENT.*missing-tree/u);
  assert.equal((await fetch(url)).status, 200);
  assert.equal(home.exitCode, null);
});

test('a stopped Home leaves no guest package build behind', async t => {
  const { home, lines } = await startHome(t, { listens: false });
  let worker;
  for await (const line of lines) if (line.startsWith('worker pid ')) { worker = Number(line.slice('worker pid '.length)); break; }
  assert.ok(isPidAlive(worker));
  home.kill('SIGKILL');
  while (isPidAlive(worker)) await new Promise(resolve => setTimeout(resolve, 50));
});
