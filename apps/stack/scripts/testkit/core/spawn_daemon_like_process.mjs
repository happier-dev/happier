import { createServer } from 'node:http';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { spawnDetachedTestProcess } from './spawn_test_process.mjs';
import { recordRuntimeSnapshotFixtureStart } from './runtime_snapshot_lifetime.mjs';

const DEFAULT_CONTROL_TOKEN = 'happier-test-daemon-control';
const STATE_PATHS_ENV = 'HAPPIER_TEST_DAEMON_STATE_PATHS_JSON';
const START_DELAY_ENV = 'HAPPIER_TEST_DAEMON_START_DELAY_MS';
const HTTP_PORT_ENV = 'HAPPIER_TEST_DAEMON_HTTP_PORT';
const CLI_VERSION_ENV = 'HAPPIER_TEST_DAEMON_CLI_VERSION';
const DIST_CLOSURE_FINGERPRINT_ENV = 'HAPPIER_TEST_DAEMON_DIST_CLOSURE_FINGERPRINT';

function normalizeStatePaths(statePaths) {
  if (!Array.isArray(statePaths) || statePaths.length === 0) {
    throw new Error('daemon-like test process requires at least one state path');
  }
  return statePaths.map((path) => String(path ?? '').trim()).filter(Boolean);
}

function normalizeNonNegativeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function normalizeFingerprint(value) {
  const fingerprint = String(value ?? '').trim().toLowerCase();
  return /^[a-f0-9]{16}$/.test(fingerprint) ? fingerprint : null;
}

export async function startDaemonLikeProcess({
  statePaths,
  httpPort = 0,
  startDelayMs = 0,
  startedWithCliVersion = 'test',
  controlToken = DEFAULT_CONTROL_TOKEN,
  distClosureFingerprint = null,
  sessionDrainFixture = null,
  script,
} = {}) {
  const paths = normalizeStatePaths(statePaths);
  const admittedFingerprint = normalizeFingerprint(distClosureFingerprint);
  const delayMs = normalizeNonNegativeNumber(startDelayMs);
  if (delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  const server = createServer((req, res) => {
    const authenticated = req.headers['x-happier-daemon-token'] === controlToken;
    // Optional real HTTP boundary for source-reload readiness fixtures.
    if (req.method === 'POST' && req.url === '/plugins/catalog/read' && authenticated && process.env.HAPPIER_TEST_RELOAD_CATALOG) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(process.env.HAPPIER_TEST_RELOAD_CATALOG);
      return;
    }
    if (req.method === 'POST' && req.url === '/ping' && authenticated) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        ...(admittedFingerprint ? { distClosureFingerprint: admittedFingerprint } : {}),
      }));
      return;
    }
    if (req.method === 'POST' && req.url === '/stop' && authenticated) {
      if (sessionDrainFixture) {
        let raw = '';
        req.setEncoding('utf8');
        req.on('data', chunk => { raw += chunk; });
        req.on('end', () => {
          const body = JSON.parse(raw || '{}');
          appendFileSync(sessionDrainFixture.log, JSON.stringify(body) + '\n');
          const result = body.stopSessions === true
            ? sessionDrainFixture.result : { status: 'stopping' };
          if (result === null || result.status === 'stopping') {
            res.once('finish', () => {
              if (sessionDrainFixture.shutdownDelayMs) {
                setTimeout(() => server.close(), sessionDrainFixture.shutdownDelayMs);
              } else {
                server.close();
              }
            });
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(result === null ? '' : JSON.stringify(result));
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'stopping' }));
      res.once('finish', () => server.close());
      return;
    }
    if (req.method === 'POST' && req.url === '/restart' && authenticated) {
      let rawBody = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => { rawBody += chunk; });
      req.on('end', () => {
        let body = {};
        try { body = rawBody ? JSON.parse(rawBody) : {}; } catch {}
        spawnDaemonLikeProcess({
          cliHomeDir: process.env.HAPPIER_HOME_DIR,
          statePaths: paths,
          internalServerUrl: process.env.HAPPIER_SERVER_URL,
          publicServerUrl: process.env.HAPPIER_WEBAPP_URL,
          startedWithCliVersion,
          distClosureFingerprint: body.successorDistClosureFingerprint ?? admittedFingerprint,
          script,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'restarting' }));
        res.once('finish', () => server.close());
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false }));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(normalizeNonNegativeNumber(httpPort), '127.0.0.1', resolve);
  });

  const address = server.address();
  const boundPort = address && typeof address === 'object' ? Number(address.port) : 0;
  const payload = JSON.stringify({
    pid: process.pid,
    httpPort: boundPort,
    controlToken,
    startedAt: Date.now(),
    startedWithCliVersion,
  }) + '\n';

  for (const statePath of paths) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, payload, 'utf-8');
  }

  return { server, statePaths: paths, httpPort: boundPort, controlToken };
}

export function spawnDaemonLikeProcess({
  cliHomeDir,
  statePaths,
  internalServerUrl = '',
  publicServerUrl = '',
  httpPort = 0,
  startDelayMs = 0,
  startedWithCliVersion = 'test',
  distClosureFingerprint = null,
  env = {},
  // A CLI stand-in that runs as its own daemon names itself, as the real CLI does.
  script = fileURLToPath(import.meta.url),
} = {}) {
  if (!cliHomeDir) {
    throw new Error('spawnDaemonLikeProcess requires cliHomeDir');
  }
  const paths = normalizeStatePaths(statePaths);

  recordRuntimeSnapshotFixtureStart(dirname(cliHomeDir));
  return spawnDetachedTestProcess(
    process.execPath,
    [script, 'daemon', 'start-sync'],
    {
      stdio: 'ignore',
      env: {
        ...process.env,
        ...env,
        HAPPIER_HOME_DIR: cliHomeDir,
        [STATE_PATHS_ENV]: JSON.stringify(paths),
        [START_DELAY_ENV]: String(normalizeNonNegativeNumber(startDelayMs)),
        [HTTP_PORT_ENV]: String(normalizeNonNegativeNumber(httpPort)),
        [CLI_VERSION_ENV]: String(startedWithCliVersion ?? 'test'),
        [DIST_CLOSURE_FINGERPRINT_ENV]: String(distClosureFingerprint ?? ''),
        ...(internalServerUrl ? { HAPPIER_SERVER_URL: internalServerUrl } : {}),
        ...(publicServerUrl ? { HAPPIER_WEBAPP_URL: publicServerUrl } : {}),
      },
    },
  );
}

export function killDetachedProcessGroup(pid, signal = 'SIGTERM') {
  if (!Number.isFinite(pid) || pid <= 0) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      process.kill(pid, signal);
      return;
    }
    process.kill(-pid, signal);
  } catch {
    // ignore cleanup failures in test harnesses
  }
}

/** What `daemon start-sync` does; a restart starts the same script again. */
export async function runAsDaemonFixtureProcess() {
  let statePaths = [];
  try {
    statePaths = JSON.parse(String(process.env[STATE_PATHS_ENV] ?? '[]'));
  } catch {
    statePaths = [];
  }
  const { server } = await startDaemonLikeProcess({
    statePaths,
    startDelayMs: process.env[START_DELAY_ENV],
    httpPort: process.env[HTTP_PORT_ENV],
    startedWithCliVersion: process.env[CLI_VERSION_ENV],
    distClosureFingerprint: process.env[DIST_CLOSURE_FINGERPRINT_ENV],
    sessionDrainFixture: JSON.parse(process.env.HAPPIER_TEST_SESSION_DRAIN_FIXTURE || 'null'),
    script: process.argv[1],
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

const invokedAsScript = (() => {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedAsScript) {
  await runAsDaemonFixtureProcess();
}
