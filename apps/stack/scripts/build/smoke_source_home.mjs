import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { reserveAvailablePort } from '../../../../packages/tests/src/testkit/network/reserveAvailablePort.ts';
import { buildSourceRuntimeBundle } from './build_source_runtime.mjs';
import { fetchHappierHealth, waitForServerReady } from '../utils/server/server.mjs';

function launch(entrypoint, { cwd, env }) {
  const child = spawn(process.execPath, [entrypoint], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let firstLine;
  let firstError;
  child.stdout.resume();
  createInterface({ input: child.stderr }).on('line', line => {
    firstLine ??= line.trim().slice(0, 400) || undefined;
    if (/^(?:[\w]*Error|Error \[\w+\]):/.test(line)) firstError ??= line.slice(0, 400);
  });
  let spawnError;
  child.once('error', error => { spawnError = error; });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal, spawnError })));
  return { child, closed, errorLine: () => firstError ?? firstLine };
}

const repoDir = fileURLToPath(new URL('../../../..', import.meta.url));
const workDir = await mkdtemp(join(repoDir, '.source-home-smoke-'));
const started = performance.now();
try {
  const built = await buildSourceRuntimeBundle({
    repoDir, outputDir: process.argv[2] ?? join(workDir, 'runtime'), component: 'server',
    serverComponent: 'happier-server-light', dbProvider: 'sqlite',
  });
  const data = join(workDir, 'data');
  await mkdir(data);
  const port = await reserveAvailablePort();
  const env = {
    ...built.env,
    PATH: process.env.PATH,
    HOME: join(workDir, 'home'),
    CI: '1',
    METRICS_ENABLED: 'false',
    HAPPIER_FILES_BACKEND: 'local',
    HAPPIER_SERVER_LIGHT_DATA_DIR: data,
    HAPPIER_SERVER_LIGHT_FILES_DIR: join(data, 'files'),
    DATABASE_URL: `file:${join(data, 'happier-server-light.sqlite')}`,
    HAPPIER_SQLITE_AUTO_MIGRATE: '0',
    HAPPIER_SERVER_HOST: '127.0.0.1',
    PORT: String(port),
  };
  const migration = launch(built.migration.command, { cwd: workDir, env });
  const migrationExit = await migration.closed;
  if (migrationExit.code !== 0) {
    throw new Error(`migration exited ${migrationExit.code ?? migrationExit.signal}: ${migrationExit.spawnError?.message ?? migration.errorLine() ?? 'no stderr'}`);
  }
  const server = launch(built.entrypoint, { cwd: workDir, env });
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForServerReady(url, { childProcess: server.child, env });
    const health = await fetchHappierHealth(url);
    if (!health.ok) throw new Error(`/health returned ${health.status ?? 'no response'} or an unexpected payload`);
    console.log(`[source-home-smoke] /health HTTP ${health.status}`);
  } catch (error) {
    if (server.child.exitCode !== null || server.child.signalCode !== null) await server.closed;
    throw new Error(server.errorLine() ?? error.message);
  } finally {
    if (server.child.exitCode === null && server.child.signalCode === null) server.child.kill('SIGTERM');
    await server.closed;
  }
} catch (error) {
  console.error(`[source-home-smoke] ${error.message}`);
  process.exitCode = 1;
} finally {
  try {
    await rm(workDir, { recursive: true });
  } catch (error) {
    console.error(`[source-home-smoke] cleanup failed: ${error.message}`);
    process.exitCode = 1;
  }
  console.log(`[source-home-smoke] elapsed ${Math.round((performance.now() - started) / 1000)}s`);
}
