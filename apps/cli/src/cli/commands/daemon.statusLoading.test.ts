import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

async function runColdDaemonRead(
  args: readonly string[],
  expensiveModules: readonly string[],
  selectedServerId?: string,
) {
  const repo = resolve(import.meta.dirname, '../../../../..');
  const entry = resolve(repo, 'apps/cli/src/index.ts');
  const privateHome = await mkdtemp(join(tmpdir(), 'happier-daemon-status-loading-'));
  try {
    if (selectedServerId) {
      await writeFile(join(privateHome, 'settings.json'), JSON.stringify({
        schemaVersion: 6,
        activeServerId: 'home-a',
        servers: {
          'home-a': { id: 'home-a', name: 'Home A', serverUrl: 'https://a.example.test', webappUrl: 'https://a.example.test' },
          'home-b': { id: 'home-b', name: 'Home B', serverUrl: 'https://b.example.test', webappUrl: 'https://b.example.test' },
        },
      }));
    }
    const script = `
      import { writeSync } from 'node:fs';
      import { registerHooks } from 'node:module';
      const expensiveModules = ${JSON.stringify(expensiveModules)};
      const loaded = new Set();
      registerHooks({ load(url, context, next) {
        for (const suffix of expensiveModules) {
          if (url.endsWith(suffix)) loaded.add(suffix);
        }
        return next(url, context);
      }});
      process.on('exit', () => writeSync(2, '\\ncoldReadImports=' + JSON.stringify([...loaded]) + '\\n'));
      process.argv = [process.execPath, ${JSON.stringify(entry)}, 'daemon', ...${JSON.stringify(args)}];
      await import(${JSON.stringify(pathToFileURL(entry).href)});
    `;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !key.startsWith('HAPPIER_') && key !== 'NODE_OPTIONS' && key !== 'DEBUG',
    ));
    return await promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--input-type=module', '-e', script,
    ], { cwd: repo, env: { ...env, HAPPIER_HOME_DIR: privateHome, HAPPIER_CLI_RUNTIME_DISABLE: '1',
      HAPPIER_CLI_UPDATE_CHECK: '0', HAPPIER_ACTIVE_SERVER_ID: selectedServerId, TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json') } })
      .then(result => ({ ...result, code: 0 }), (error: unknown) => {
        if (error instanceof Error && 'code' in error && typeof error.code === 'number'
            && 'stderr' in error && typeof error.stderr === 'string'
            && 'stdout' in error && typeof error.stdout === 'string') {
          return { code: error.code, stderr: error.stderr, stdout: error.stdout };
        }
        throw error;
      });
  } finally {
    await rm(privateHome, { recursive: true, force: true });
  }
}

it('reads daemon status from a cold CLI without loading the daemon startup runtime', async () => {
  const { code, stdout, stderr } = await runColdDaemonRead(
    ['status', '--json'],
    ['/daemon/startDaemon.ts', '/cli/commands/daemonControl.ts'],
  );
  expect(code).toBe(0);
  expect(JSON.parse(stdout)).toMatchObject({ daemon: { running: false, healthy: false } });
  expect(stderr).toContain('coldReadImports=[]\n');
}, 120_000);

it.each([
  { serverId: 'home-b', serverUrl: 'https://b.example.test' },
  { serverId: 'unknown-home', serverUrl: '' },
])('shows the signed-out daemon status for $serverId', async ({ serverId, serverUrl }) => {
  const { code, stdout } = await runColdDaemonRead(['status', '--json'], [], serverId);
  expect(code, 'status command exit code').toBe(0);
  const status = JSON.parse(stdout);
  expect(status).toMatchObject({ server: { activeServerId: serverId }, auth: { authenticated: false } });
  expect(status.server.serverUrl, `reported Home URL: ${status.server.serverUrl}`).toBe(serverUrl);
}, 120_000);

it('reports when there is no daemon to list without loading service and process control commands', async () => {
  const { code, stdout, stderr } = await runColdDaemonRead(
    ['list'],
    ['/daemon/startDaemon.ts', '/daemon/controlClient.ts', '/daemon/service/cli.ts'],
  );
  expect(code).toBe(1);
  expect(stdout).toBe('');
  expect(stderr).toContain('coldReadImports=[]\n');
}, 120_000);
