// needs built packages
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from './testkit/core/temp_fixture.mjs';

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  test(`the Stack happier wrapper passes ${signal} to its CLI`, {
    skip: process.platform === 'win32' ? 'POSIX terminal signals' : false,
    // The first start of the CLI from its sources translates all of them.
    timeout: 120_000,
  }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'happier-wrapper-signal-' });
    const pidFile = fixture.path('pid');
    const preload = fixture.path('record-pid.mjs');
    const entrypoint = fileURLToPath(new URL('../../cli/src/index.ts', import.meta.url));
    await writeFile(preload, `
      import { writeFileSync } from 'node:fs';
      if (process.argv[1] === ${JSON.stringify(entrypoint)}) {
        writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      }
    `);
    const home = createServer();
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const endpoint = `http://127.0.0.1:${home.address().port}`;
    const request = once(home, 'request', { signal: t.signal });
    const cli = spawn(process.execPath, [
      fileURLToPath(new URL('../bin/happier.mjs', import.meta.url)), 'auth', 'request', '--json',
    ], {
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${preload}`].filter(Boolean).join(' '),
        HOME: fixture.path('home'),
        HAPPIER_HOME_DIR: fixture.path('cli-home'),
        HAPPIER_STACK_HOME_DIR: fixture.path('stack-home'),
        HAPPIER_STACK_SYNC_BUNDLED_WORKSPACES: '0',
        HAPPIER_STACK_DISABLE_STACK_ENV_AUTOLOAD: '1',
        HAPPIER_STACK_RUNTIME_MODE: 'direct',
        HAPPIER_SERVER_URL: endpoint,
        HAPPIER_PUBLIC_SERVER_URL: endpoint,
        HAPPIER_WEBAPP_URL: endpoint,
      },
    });
    const closed = once(cli, 'close');
    let sourcePid;
    try {
      const connection = await Promise.race([request, closed.then(() => null)]);
      assert.ok(connection, 'the source CLI must reach the isolated Home');
      sourcePid = Number(await readFile(pidFile, 'utf8'));
      const [incoming] = connection;
      const disconnected = once(incoming.socket, 'close', { signal: t.signal });
      cli.kill(signal);
      await Promise.race([
        disconnected,
        closed.then(() => {
          assert.throws(() => process.kill(sourcePid, 0), { code: 'ESRCH' },
            'the CLI must exit before the foreground wrapper does');
        }),
      ]);
      await closed;
      await disconnected;
    } finally {
      if (sourcePid) {
        try { process.kill(sourcePid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      if (cli.exitCode === null && cli.signalCode === null) cli.kill('SIGKILL');
      await closed;
      home.closeAllConnections();
      await new Promise(resolve => home.close(resolve));
    }
  });
}
