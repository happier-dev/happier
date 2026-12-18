import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

import * as tar from 'tar';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { recoverHistoricalAccountAndOpenSession } from '@happier-tests/ui-historical-account-recovery';

import { waitForOkHealth } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { spawnLoggedProcess, type SpawnedProcess } from '../../src/testkit/process/spawnProcess';
import { withWorkspaceSourceRuntime } from '../../src/testkit/process/tsxImportHook';
import { createRunDirs } from '../../src/testkit/runDir';

const root = repoRootDir();
const fixtureDir = join(root, 'packages/tests/fixtures/continuity-0.2');
const archivePath = join(fixtureDir, 'home-and-client.tar.gz');
// Produced by ../0.2 at ff95c165f6d4be5efa220d050f03d54e826d1526.
const archiveSha256 = '287001864115c82c8dd3ba6caaf3ba722d23390db31ceaa666b7f9b8403a1d4c';
const legacySession = ['cmulcrx760002f8hdx67wcq6r', 'historical legacy-secret message'] as const;
const run = createRunDirs({ runLabel: 'continuity-02-to-03' });
const execFileAsync = promisify(execFile);

async function availableLoopbackPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('No loopback port allocated');
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

function databaseCounts(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
    return {
      accounts: count('Account'),
      machines: count('Machine'),
      sessions: count('Session'),
      messages: count('SessionMessage'),
      migrations: count('_prisma_migrations'),
    };
  } finally {
    db.close();
  }
}

describe('0.2 E2EE Accounts survive the one-way 0.3 upgrade', () => {
  let server: SpawnedProcess | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  async function startHistoricalHome(label: string) {
    const testDir = run.testDir(label);
    const archive = await readFile(archivePath);
    expect(createHash('sha256').update(archive).digest('hex')).toBe(archiveSha256);
    await tar.x({ file: archivePath, cwd: testDir, strict: true });

    const serverDataDir = join(testDir, 'server-light-data');
    await mkdir(serverDataDir, { recursive: true });
    await cp(join(testDir, 'server-02/happier-server-light.sqlite'), join(serverDataDir, 'happier-server-light.sqlite'));
    await cp(join(testDir, 'server-02/handy-master-secret.txt'), join(serverDataDir, 'handy-master-secret.txt'));

    const dbPath = join(serverDataDir, 'happier-server-light.sqlite');
    expect(databaseCounts(dbPath)).toEqual({ accounts: 3, machines: 3, sessions: 7, messages: 7, migrations: 54 });

    const port = await availableLoopbackPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: '',
      PORT: String(port),
      PUBLIC_URL: baseUrl,
      HAPPIER_CANONICAL_SERVER_URL: baseUrl,
      METRICS_ENABLED: 'false',
      HAPPIER_AUTH_REQUIRE_KEY_CHALLENGE_V2: undefined,
      HAPPIER_DB_PROVIDER: 'sqlite',
      HAPPY_DB_PROVIDER: 'sqlite',
      HAPPIER_SERVER_HOST: '127.0.0.1',
      HAPPY_SERVER_HOST: '127.0.0.1',
      HAPPIER_SERVER_LIGHT_DATA_DIR: serverDataDir,
      HAPPY_SERVER_LIGHT_DATA_DIR: serverDataDir,
      HAPPIER_SERVER_LIGHT_FILES_DIR: join(serverDataDir, 'files'),
      HAPPY_SERVER_LIGHT_FILES_DIR: join(serverDataDir, 'files'),
      HAPPIER_SQLITE_AUTO_MIGRATE: '1',
      HAPPIER_SQLITE_MIGRATIONS_DIR: join(root, 'apps/server/prisma/sqlite/migrations'),
      HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY: 'personal-home-update-record-v1',
    };
    server = spawnLoggedProcess({
      command: 'bun',
      // Startup migration runs under Bun. Use source exports and the server's runtime aliases.
      args: ['--conditions=happier-source', '--tsconfig-override', join(root, 'apps/server/tsconfig.exec.json'), join(root, 'apps/server/sources/main.light.ts')],
      cwd: root,
      env,
      stdoutPath: join(testDir, 'server.stdout.log'),
      stderrPath: join(testDir, 'server.stderr.log'),
    });
    await waitForOkHealth(baseUrl, { timeoutMs: 90_000 });

    expect(databaseCounts(dbPath)).toMatchObject({ accounts: 3, machines: 3, sessions: 7, messages: 7 });
    expect(databaseCounts(dbPath).migrations).toBeGreaterThan(54);
    return { testDir, baseUrl, dbPath };
  }

  async function refusedCli(cliHome: string, baseUrl: string, args: string[]) {
    const clientEnv = withWorkspaceSourceRuntime({
      ...process.env,
      HAPPIER_HOME_DIR: cliHome,
      HAPPIER_ACTIVE_SERVER_ID: 'cloud',
      HAPPIER_SERVER_URL: baseUrl,
      HAPPIER_LOCAL_SERVER_URL: baseUrl,
      HAPPIER_WEBAPP_URL: baseUrl,
      HAPPIER_STACK_CLI_ROOT_DISABLE: '1',
      HAPPIER_DISABLE_AUTO_UPDATE: '1',
    }, root);
    const file = join(cliHome, 'servers/cloud/access.key');
    const before = await readFile(file);
    try {
      await execFileAsync(process.execPath, [join(root, 'apps/cli/src/index.ts'), ...args], {
        cwd: root, env: clientEnv, timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
      });
    } catch (error) {
      const failure = error as { code?: string | number; stdout?: string };
      expect(failure.code).toBe(1);
      expect((await readFile(file)).equals(before)).toBe(true);
      // Do not include process output or the stored credential in failure diagnostics.
      let result: unknown;
      try {
        result = JSON.parse(failure.stdout ?? '');
      } catch {
        throw new Error('Expected a structured CLI refusal');
      }
      return result;
    }
    throw new Error('An Account-only archive was accepted as a paired terminal');
  }

  it('refuses an Account-only CLI invocation and recovers its 0.2 encrypted Session in the app', async () => {
    const { testDir, baseUrl, dbPath } = await startHistoricalHome('manual-key-recovery-home');
    const legacyHome = join(testDir, 'client-02-legacy');
    const legacyFile = join(legacyHome, 'servers/cloud/access.key');
    const legacy = JSON.parse(await readFile(legacyFile, 'utf8')) as { token: string; secret: string };
    const preUpgrade = await fetch(`${baseUrl}/v1/account/encryption/currentness`, {
      headers: { Authorization: `Bearer ${legacy.token}` },
    });
    expect(await preUpgrade.json()).toMatchObject({
      error: 'migration-required',
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
    });

    // This archive has an Account-only sign-in and no paired installation.
    // Use its own profile, never a different Account's saved Machine mapping.
    const status = await refusedCli(legacyHome, baseUrl, ['auth', 'status', '--json']);
    expect(status).toMatchObject({
      ok: false, kind: 'auth_status',
      error: { code: 'not_authenticated', reason: 'cli_relogin_required' },
    });

    const recoverySecret = decodeBase64(legacy.secret, 'base64url');
    try {
      const recovered = await recoverHistoricalAccountAndOpenSession({
        endpointUrl: baseUrl, previousToken: legacy.token, recoverySecret, sessionId: legacySession[0],
      });
      expect(recovered).toMatchObject({
        mode: 'e2ee', enrolledBefore: false, enrolledAfter: true,
        messages: [{ content: { content: { type: 'text', text: legacySession[1] } } }],
      });
      expect(databaseCounts(dbPath)).toMatchObject({ accounts: 3, sessions: 7, messages: 7 });
    } finally {
      recoverySecret.fill(0);
    }
  });

  it('preserves the historical data-key profile when Session List needs a paired terminal', async () => {
    const { testDir, baseUrl } = await startHistoricalHome('historical-data-key-home');
    const cliHome = join(testDir, 'client-home');
    await mkdir(join(cliHome, 'servers/cloud'), { recursive: true });
    await cp(join(testDir, 'client-02-data/servers/cloud/access.key'), join(cliHome, 'servers/cloud/access.key'));
    const savedState = JSON.parse(await readFile(join(testDir, 'client-02-data/settings.json'), 'utf8')) as {
      activeServerId: string;
      servers: { cloud: { id: string; name: string; serverUrl: string; webappUrl: string } };
    };
    expect(savedState.activeServerId).toBe('cloud');
    expect(savedState.servers.cloud).toMatchObject({ id: 'cloud', name: 'Happier Cloud', serverUrl: 'http://127.0.0.1:39357' });
    // Retarget only the copied test profile to the ephemeral loopback port.
    await writeFile(join(cliHome, 'settings.json'), JSON.stringify({
      ...savedState,
      servers: { ...savedState.servers, cloud: { ...savedState.servers.cloud, serverUrl: baseUrl, webappUrl: baseUrl } },
    }));

    const list = await refusedCli(cliHome, baseUrl, ['session', 'list', '--json', '--limit', '10']);
    expect(list).toMatchObject({ ok: false, error: { code: 'cli_relogin_required' } });
  }, 180_000);
});
