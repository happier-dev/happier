import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';

import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { withTempDir } from '@/testkit/fs/tempDir';

vi.mock('node:child_process', { spy: true });
vi.mock('node:fs/promises', { spy: true });
vi.mock('@happier-dev/cli-common/firstPartyRuntime', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/firstPartyRuntime')>(),
  prepareFirstPartyComponentPayloadFromGitHubRelease: vi.fn(),
}));

const { parseEnvText, prepareFirstPartyComponentPayloadFromGitHubRelease, writePersonalHomeServerArtifactCapability } =
  await import('@happier-dev/cli-common/firstPartyRuntime');
const { createLocalPersonalHome } = await import('./createLocalPersonalHome');

const serverIdentityId = 'srv_personal_home_install_test';
const baselineMigration = '20260122190000_baseline';
const baselineSqlPath = fileURLToPath(new URL(
  '../../../../../server/prisma/sqlite/migrations/' + baselineMigration + '/migration.sql',
  import.meta.url,
));
const featureDefaults = FeaturesResponseSchema.parse({ features: {} }).capabilities;
const token = `hdr.${Buffer.from(JSON.stringify({
  sub: 'local-home-account', provenance: { v: 1, kind: 'account', authority: 'present_user' },
})).toString('base64url')}.sig`;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(spawn).mockReset();
  vi.mocked(rename).mockRestore();
  vi.mocked(writeFile).mockRestore();
  vi.mocked(spawnSync).mockReset();
  vi.mocked(prepareFirstPartyComponentPayloadFromGitHubRelease).mockReset();
});

it.skipIf(process.platform !== 'linux').each(['fresh', 'interrupted', 'stop failed', 'definition write failed', 'restart failed', 'uninstalled', 'alpha beside stable', 'cut during payload', 'cut before configuration', 'cut before migration', 'cut before schema commit', 'cut after migration', 'cut before starting the registered service', 'cut with an Account', 'cut with unreadable database', 'cut with foreign identity', 'cut with a stored public file'] as const)(
  'signs in and closes signup on the managed Home (%s)',
  async (scenario) => {
    await withTempDir('fo-cx-CX40-', async (root) => {
      vi.stubEnv('HOME', root);
      vi.stubEnv('XDG_CONFIG_HOME', join(root, '.config'));
      vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'cli'));
      vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', undefined);
      vi.stubEnv('HAPPIER_SERVER_URL', undefined);
      vi.stubEnv('HAPPIER_WEBAPP_URL', undefined);
      const commandsDir = join(root, 'commands');
      await mkdir(commandsDir);
      await writeFile(join(commandsDir, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      vi.stubEnv('PATH', [commandsDir, process.env.PATH].join(delimiter));
      (await import('@/configuration')).reloadConfiguration();

      const cutBeforeSchemaCommit = scenario === 'cut before schema commit';
      const cutBeforeRegisteredServiceStarts = scenario === 'cut before starting the registered service';
      const refuseRetry = scenario === 'cut with an Account' || scenario === 'cut with unreadable database'
        || scenario === 'cut with foreign identity' || scenario === 'cut with a stored public file';
      const cutWithDatabase = cutBeforeSchemaCommit || cutBeforeRegisteredServiceStarts
        || scenario === 'cut after migration' || refuseRetry;
      const migrationName = cutWithDatabase ? baselineMigration : '20260903000000_test';
      const migrationSql = cutWithDatabase ? await readFile(baselineSqlPath, 'utf8') : 'CREATE TABLE TestFixture (id TEXT);';
      const alpha = scenario === 'alpha beside stable' || scenario.startsWith('cut ');
      const suffix = alpha ? 'alpha' : 'dev';
      const versionId = `0.3.0-${suffix}.1`;
      const serviceName = `happier-server-${suffix}.service`;
      const lineHome = join(root, alpha ? '.happier-alpha' : '.happier');
      const installRoot = join(lineHome, `self-host-${suffix}`);
      const statePath = join(installRoot, 'self-host-state.json');
      const installedBinaryPath = join(installRoot, 'bin', 'happier-server');
      const firstInstalledMtime = 1_000_000;
      const serviceEnvPath = join(root, '.config', 'systemd', 'user', `happier-server-${suffix}.env`);
      const dataDir = join(installRoot, 'data');
      const databasePath = join(dataDir, 'happier-server-light.sqlite');
      const restorePointsDir = join(dataDir, 'backups', 'restore-points');
      const preparedRestorePoints: string[] = [];
      let migrationSteps = 0;
      let downloadedBinaryInode: number | undefined;
      const prepare = vi.mocked(prepareFirstPartyComponentPayloadFromGitHubRelease);
      prepare.mockImplementation(async ({ onProgress }) => {
        onProgress?.({ phase: 'resolvingRelease' });
        onProgress?.({ phase: 'downloading', receivedBytes: 64 });
        onProgress?.({ phase: 'verifying' });
        onProgress?.({ phase: 'unpacking' });
        const payloadRoot = await mkdtemp(join(root, 'download-'));
        const migrationsDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', migrationName);
        await mkdir(migrationsDir, { recursive: true });
        await writeFile(join(migrationsDir, 'migration.sql'), migrationSql);
        const downloadedBinary = join(payloadRoot, 'happier-server');
        await writeFile(downloadedBinary, 'server process fixture', { mode: 0o755 });
        await writePersonalHomeServerArtifactCapability(payloadRoot);
        downloadedBinaryInode = (await stat(downloadedBinary)).ino;
        return {
          componentId: 'happier-server', channel: alpha ? 'alpha' : 'publicdev',
          payloadRoot, versionId, source: null, cleanup: async () => {
            await rm(payloadRoot, { recursive: true, force: true });
          },
        };
      });

      let serviceRunning = false;
      let registeredServiceEnvAtCut: Buffer | undefined;
      let anonymousSignup = false;
      let origin = '';
      let createdAccounts = 0;
      let accountPublicKey: string | undefined;
      let interruptFirstAccountResponse = scenario === 'interrupted';
      let failClosedRestart = scenario === 'restart failed';
      let failClosureStop = scenario === 'stop failed';
      let failDefinitionWrite = scenario === 'definition write failed';
      const publicSignupReadbacks: boolean[] = [];
      const server = createServer(async (request, response) => {
        const authenticated = request.headers.authorization === `Bearer ${token}`;
        const json = (body: object, status = 200) =>
          response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        if (request.url === '/health' || request.url === '/ping') return json({ ok: true });
        if (request.url === '/v1/features' || request.url === '/v1/features/authenticated') {
          if (request.url === '/v1/features') publicSignupReadbacks.push(anonymousSignup);
          return json({
            features: {},
            capabilities: {
              serverIdentity: { serverIdentityId },
              auth: {
                ...featureDefaults.auth,
                keyChallenge: { v2: true },
                signup: { methods: [{ id: 'anonymous', enabled: anonymousSignup }] },
              },
              encryption: { ...featureDefaults.encryption, storagePolicy: 'plaintext_only', defaultAccountMode: 'plain' },
            },
            ...(authenticated ? {
              homeConnectionDescriptor: {
                v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl: origin, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64), relayUrls: ['https://relay.example.test/'] }],
              },
            } : {}),
          });
        }
        if (request.url === '/v1/auth/challenge') {
          return json({
            challengeId: 'personal-home-create-challenge', nonce: 'random-nonce',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin, serverIdentityId },
          });
        }
        if (request.url === '/v1/auth/ping') return json({}, authenticated ? 200 : 401);
        if (request.url === '/v1/auth') {
          let body = '';
          for await (const chunk of request) body += String(chunk);
          const { publicKey } = JSON.parse(body) as { publicKey: string };
          if (publicKey === accountPublicKey) return json({ token });
          if (!anonymousSignup) return json({ error: 'signup-disabled' }, 403);
          const database = new DatabaseSync(databasePath);
          try {
            if (cutWithDatabase) {
              database.prepare('INSERT INTO Account (id, publicKey, updatedAt) VALUES (?, ?, ?)')
                .run('local-home-account', publicKey, new Date().toISOString());
            } else {
              database.prepare('INSERT INTO Account (id) VALUES (?)').run('local-home-account');
            }
          } finally {
            database.close();
          }
          createdAccounts += 1;
          accountPublicKey = publicKey;
          // Mark the installed file after the first payload and before closure can touch it.
          utimesSync(installedBinaryPath, firstInstalledMtime / 1_000, firstInstalledMtime / 1_000);
          if (interruptFirstAccountResponse) {
            interruptFirstAccountResponse = false;
            return json({ error: 'fixture-account-response-interrupted' }, 503);
          }
          return json({ token });
        }
        return json({}, 404);
      });

      const probeAccountFromNewConnection = () => new Promise<number | undefined>((resolve, reject) => {
        get(`${origin}/v1/auth/ping`, {
          agent: false,
          headers: { Authorization: `Bearer ${token}` },
        }, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).once('error', reject);
      });

      const realSpawnSync = (await vi.importActual<typeof import('node:child_process')>('node:child_process')).spawnSync;
      vi.mocked(spawnSync).mockImplementation((command, args, options) => {
        if (command !== 'systemctl') return realSpawnSync(command, args, options);
        const unit = args?.find((arg) => arg.endsWith('.service'));
        if (unit === serviceName) {
          if ((args?.includes('stop') || (args?.includes('disable') && args.includes('--now'))) && serviceRunning) {
            if (createdAccounts === 1 && failClosureStop) {
              failClosureStop = false;
              return { status: 1, stdout: '', stderr: 'fixture-stop-failed', pid: 0, output: [], signal: null };
            }
            server.close();
            server.closeAllConnections();
            serviceRunning = false;
            if (createdAccounts === 1 && failDefinitionWrite) {
              failDefinitionWrite = false;
              renameSync(serviceEnvPath, `${serviceEnvPath}.fixture-backup`);
              mkdirSync(serviceEnvPath);
            }
          }
          if (args?.includes('restart') || args?.includes('start') || (args?.includes('enable') && args.includes('--now'))) {
            if (cutBeforeRegisteredServiceStarts && !capturedCut) {
              registeredServiceEnvAtCut = readFileSync(serviceEnvPath);
              cutInstall();
            }
            const env = parseEnvText(readFileSync(serviceEnvPath, 'utf8'));
            const readValue = (name: string) => env[name]?.slice(1, -1);
            const port = Number(readValue('PORT'));
            const configuredSignup = readValue('AUTH_ANONYMOUS_SIGNUP_ENABLED') === '1';
            if (!configuredSignup && failClosedRestart) {
              failClosedRestart = false;
              return { status: 1, stdout: '', stderr: 'fixture-restart-failed', pid: 0, output: [], signal: null };
            }
            if (cutWithDatabase && !serviceRunning) {
              const secretPath = join(dataDir, 'handy-master-secret.txt');
              if (!existsSync(secretPath)) writeFileSync(secretPath, 'test-master-secret');
              const database = new DatabaseSync(databasePath);
              try {
                database.prepare('INSERT OR IGNORE INTO SimpleCache (key, value, updatedAt) VALUES (?, ?, ?)')
                  .run('server.identity.v1', serverIdentityId, new Date().toISOString());
              } finally {
                database.close();
              }
            }
            anonymousSignup = configuredSignup;
            origin = `http://127.0.0.1:${port}`;
            if (!serviceRunning) server.listen(port, '127.0.0.1');
            serviceRunning = true;
            const receiptPath = readValue('HAPPIER_SERVER_STARTUP_RECEIPT_PATH');
            const nonce = readValue('HAPPIER_SERVER_STARTUP_RECEIPT_NONCE');
            if (receiptPath && nonce) {
              writeFileSync(receiptPath, JSON.stringify({
                nonce, pid: process.pid, host: '127.0.0.1', port,
                personalHomeReadiness: { authenticated: true, homeServerIdentityId: serverIdentityId, accountCount: createdAccounts, sessionCount: 0 },
              }));
            }
          }
        }
        const stdout = unit === serviceName && existsSync(serviceEnvPath)
          ? `LoadState=loaded\nActiveState=${serviceRunning ? 'active' : 'inactive'}\nSubState=${serviceRunning ? 'running' : 'dead'}\nUnitFileState=enabled\n`
          : 'LoadState=not-found\n';
        return { status: 0, stdout, stderr: '', pid: 0, output: [], signal: null };
      });

      const cutSnapshot = join(root, 'cut-snapshot');
      const installedEnvPath = join(installRoot, 'config', 'server.env');
      let capturedCut = false;
      const cutInstall = () => {
        capturedCut = true;
        cpSync(installRoot, cutSnapshot, {
          recursive: true,
          verbatimSymlinks: true,
          filter: (path) => path !== join(dataDir, '.operations', 'lock'),
        });
        throw new Error('fixture-cut-install');
      };
      if (scenario === 'cut during payload') {
        const original = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).rename;
        vi.mocked(rename).mockImplementation(async (from, to) => {
          await original(from, to);
          if (!capturedCut && to === dirname(installedBinaryPath)) cutInstall();
        });
      }
      if (scenario === 'cut before configuration') {
        const original = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).writeFile;
        vi.mocked(writeFile).mockImplementation(async (path, data, options) => {
          if (!capturedCut && path === installedEnvPath) cutInstall();
          await original(path, data, options);
        });
      }

      vi.mocked(spawn).mockImplementation((command, args) => {
        if (scenario === 'cut before migration' && !capturedCut) cutInstall();
        expect(command).toBe(join(installRoot, 'bin', 'happier-server'));
        expect(args).toEqual(['--migrate-only']);
        migrationSteps += 1;
        const child = new EventEmitter() as ReturnType<typeof spawn>;
        void (async () => {
          if (!existsSync(databasePath) || cutBeforeSchemaCommit && migrationSteps === 2) {
            mkdirSync(dirname(databasePath), { recursive: true });
            const database = new DatabaseSync(databasePath);
            const ledgerOnly = cutBeforeSchemaCommit && !capturedCut;
            try {
              database.exec('CREATE TABLE IF NOT EXISTS _prisma_migrations (migration_name TEXT NOT NULL, checksum TEXT NOT NULL, finished_at TEXT, rolled_back_at TEXT)');
              if (!ledgerOnly && cutWithDatabase) {
                database.exec(migrationSql);
                if (scenario === 'cut with an Account') {
                  database.prepare('INSERT INTO Account (id, publicKey, updatedAt) VALUES (?, ?, ?)')
                    .run('existing-account', 'fixture-public-key', new Date().toISOString());
                }
                if (scenario === 'cut with foreign identity') {
                  database.prepare('INSERT INTO SimpleCache (key, value, updatedAt) VALUES (?, ?, ?)')
                    .run('server.identity.v1', 'srv_foreign', new Date().toISOString());
                }
              } else if (!ledgerOnly) {
                database.exec('CREATE TABLE SimpleCache (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
                database.exec('CREATE TABLE Account (id TEXT PRIMARY KEY); CREATE TABLE Session (id TEXT PRIMARY KEY)');
                database.prepare('INSERT INTO SimpleCache VALUES (?, ?)').run('server.identity.v1', serverIdentityId);
              }
              if (!ledgerOnly) {
                database.prepare('INSERT INTO _prisma_migrations VALUES (?, ?, ?, NULL)')
                  .run(migrationName, createHash('sha256').update(migrationSql).digest('hex'), new Date().toISOString());
              }
            } finally {
              database.close();
            }
            if (!cutWithDatabase) writeFileSync(join(dataDir, 'handy-master-secret.txt'), 'test-master-secret');
            if (scenario === 'cut with unreadable database') writeFileSync(databasePath, 'invalid SQLite file');
            if (cutWithDatabase && !cutBeforeRegisteredServiceStarts && !capturedCut) cutInstall();
          } else {
            for (const archive of await readdir(restorePointsDir).catch(() => [])) {
              if ((await readFile(join(restorePointsDir, archive))).length > 0) preparedRestorePoints.push(archive);
            }
          }
        })().then(() => child.emit('close', 0), (error) => child.emit('error', error));
        return child;
      });

      const runtime = { channel: alpha ? 'alpha' : 'dev', mode: 'user' } as const;
      const stableRoot = join(root, '.happier', 'self-host');
      const stableStatePath = join(stableRoot, 'self-host-state.json');
      const stableEnvPath = join(stableRoot, 'config', 'server.env');
      const stablePort = 3005;
      const stableEnv = `PORT=${stablePort}\n`;
      const stableDatabasePath = join(stableRoot, 'data', 'happier-server-light.sqlite');
      const stableShimPath = join(root, '.happier', 'bin', 'happier-server');
      const stableUnitPath = join(root, '.config', 'systemd', 'user', 'happier-server.service');
      const stableState = JSON.stringify({ channel: 'stable', mode: 'user', version: '0.2.9',
        baseUrl: `http://127.0.0.1:${stablePort}` });
      if (scenario === 'alpha beside stable') {
        await mkdir(join(stableRoot, 'data'), { recursive: true });
        await mkdir(dirname(stableUnitPath), { recursive: true });
        await mkdir(dirname(stableEnvPath), { recursive: true });
        await writeFile(stableEnvPath, stableEnv);
        await mkdir(dirname(stableShimPath), { recursive: true });
        await writeFile(stableShimPath, 'stable server shim');
        await writeFile(stableStatePath, stableState);
        await writeFile(stableDatabasePath, 'stable database fixture');
        await writeFile(stableUnitPath, '[Service]\nExecStart=/fixture/stable/happier-server\n');
      }
      try {
        if (scenario === 'interrupted') {
          await expect(createLocalPersonalHome(runtime)).rejects.toThrow('fixture-account-response-interrupted');
          expect(createdAccounts).toBe(1);
          // Characterize the existing local window after the Account write. An OS restart
          // before closure publication still loads the original service environment.
          expect(anonymousSignup).toBe(true);
          expect(await probeAccountFromNewConnection()).toBe(200);
          spawnSync('systemctl', ['--user', 'stop', serviceName]);
          spawnSync('systemctl', ['--user', 'start', serviceName]);
          expect(anonymousSignup).toBe(true);
        }
        if (scenario === 'stop failed') {
          await expect(createLocalPersonalHome(runtime)).rejects.toThrow();
          expect(failClosureStop).toBe(false);
          expect(createdAccounts).toBe(1);
          expect(serviceRunning).toBe(true);
          expect(anonymousSignup).toBe(true);
          expect(migrationSteps).toBe(1);
        }
        if (scenario === 'definition write failed') {
          await expect(createLocalPersonalHome(runtime)).rejects.toThrow();
          expect(failDefinitionWrite).toBe(false);
          expect(createdAccounts).toBe(1);
          expect(serviceRunning).toBe(false);
          expect(migrationSteps).toBe(1);
          const canonicalEnv = parseEnvText(await readFile(join(installRoot, 'config', 'server.env'), 'utf8'));
          expect(canonicalEnv.AUTH_ANONYMOUS_SIGNUP_ENABLED).toBe('0');
          rmdirSync(serviceEnvPath);
          renameSync(serviceEnvPath + '.fixture-backup', serviceEnvPath);
          spawnSync('systemctl', ['--user', 'start', serviceName]);
          expect(anonymousSignup).toBe(true);
        }
        if (scenario === 'restart failed') {
          await expect(createLocalPersonalHome(runtime)).rejects.toThrow('fixture-restart-failed');
          expect(createdAccounts).toBe(1);
          expect(serviceRunning).toBe(false);
          expect(migrationSteps).toBe(1);
          // Boot directly from the persisted systemd authority after failed activation.
          spawnSync('systemctl', ['--user', 'start', serviceName]);
          expect(anonymousSignup).toBe(false);
        }
        if (scenario === 'uninstalled') {
          await createLocalPersonalHome(runtime);
          const { uninstallRelayRuntime } = await import('@/capabilities/systemTasks/relayRuntime/liveRelayRuntime');
          await uninstallRelayRuntime({ ...runtime, target: { kind: 'local' } });
          await expect(readFile(databasePath)).resolves.toBeDefined();
          await expect(readFile(join(installRoot, 'bin', 'prisma', 'sqlite', 'migrations', migrationName, 'migration.sql')))
            .rejects.toMatchObject({ code: 'ENOENT' });
          preparedRestorePoints.length = 0;
        }
        let cutDatabaseInode: number | undefined;
        if (scenario.startsWith('cut ')) {
          await expect(createLocalPersonalHome(runtime)).rejects.toThrow('fixture-cut-install');
          expect(capturedCut).toBe(true);
          expect(existsSync(join(cutSnapshot, 'bin', 'happier-server'))).toBe(true);
          expect(existsSync(join(cutSnapshot, 'config', 'server.env'))).toBe(scenario === 'cut before migration' || cutWithDatabase);
          expect(serviceRunning).toBe(false);
          renameSync(installRoot, join(root, 'after-handled-failure'));
          renameSync(cutSnapshot, installRoot);
          if (registeredServiceEnvAtCut) writeFileSync(serviceEnvPath, registeredServiceEnvAtCut);
          if (cutWithDatabase) cutDatabaseInode = (await stat(databasePath)).ino;
        }
        if (refuseRetry) {
          const storedPublicFile = join(dataDir, 'files', 'existing-public.txt');
          if (scenario === 'cut with a stored public file') {
            await mkdir(dirname(storedPublicFile), { recursive: true });
            await writeFile(storedPublicFile, 'existing public data');
          }
          const databaseBefore = await readFile(databasePath);
          await expect(createLocalPersonalHome(runtime)).rejects.toThrow();
          await expect(readFile(databasePath)).resolves.toEqual(databaseBefore);
          if (scenario === 'cut with a stored public file') {
            await expect(readFile(storedPublicFile, 'utf8')).resolves.toBe('existing public data');
          }
          expect(migrationSteps).toBe(1);
          expect(serviceRunning).toBe(false);
          return;
        }
        const progress: Array<{ stepId?: string; tsMs: number }> = [];
        const complete = await createLocalPersonalHome(runtime, { onEvent: event => { progress.push(event); } });
        if (scenario === 'fresh') {
          expect((await stat(installedBinaryPath)).ino).toBe(downloadedBinaryInode);
          expect(progress.map(event => event.stepId)).toEqual([
            'personal_home.acquire', 'personal_home.verify_payload', 'personal_home.unpack_payload',
            'relay.install', 'relay.install.databaseUpgrade', 'relay.start', 'personal_home.close_signup',
          ]);
          expect(progress.every(event => Number.isSafeInteger(event.tsMs) && event.tsMs > 0)).toBe(true);
        }
        if (scenario === 'fresh' || scenario === 'alpha beside stable') {
          const installed = parseEnvText(await readFile(installedEnvPath, 'utf8'));
          expect(installed.HAPPIER_MANAGED_RELAY_PURPOSE).toBe('personal-home');
          expect(installed).not.toHaveProperty('HAPPIER_IROH_RELAY_URLS');
          expect(installed.HAPPIER_IROH_RELAY_POLICY ?? 'automatic').toBe('automatic');
        }
        expect(complete).toMatchObject({ homeServerIdentityId: serverIdentityId, accountCreated: alpha || scenario === 'fresh' || scenario === 'interrupted' });
        const { getServerProfile } = await import('@/server/serverProfiles');
        await expect(getServerProfile(complete.profileId)).resolves.toMatchObject({
          homeConnectionDescriptor: { homeServerIdentityId: serverIdentityId, canonicalServerUrl: origin },
        });
        const { readStoredCredentialsForServerId } = await import('@/persistence');
        const credentials = await readStoredCredentialsForServerId(complete.profileId);
        expect(credentials?.token).toBe(token);
        expect(createdAccounts).toBe(1);
        expect(anonymousSignup).toBe(false);
        expect(publicSignupReadbacks[0]).toBe(true);
        expect(publicSignupReadbacks.at(-1)).toBe(false);
        expect(JSON.parse(await readFile(statePath, 'utf8')).version).toBe(versionId);
        if (scenario === 'fresh' || scenario === 'cut after migration') {
          const masterSecretPath = join(dataDir, 'handy-master-secret.txt');
          const [database, configuration, masterSecret] = await Promise.all([
            readFile(databasePath), readFile(installedEnvPath), readFile(masterSecretPath),
          ]);
          await expect(createLocalPersonalHome(runtime)).resolves.toMatchObject({
            profileId: complete.profileId,
            homeServerIdentityId: serverIdentityId,
            accountCreated: false,
          });
          await expect(readFile(databasePath)).resolves.toEqual(database);
          await expect(readFile(installedEnvPath)).resolves.toEqual(configuration);
          await expect(readFile(masterSecretPath)).resolves.toEqual(masterSecret);
          expect(createdAccounts).toBe(1);
        }
        if (scenario === 'uninstalled') {
          expect(migrationSteps).toBe(2);
          expect(preparedRestorePoints.length).toBeGreaterThan(0);
        } else {
          expect(migrationSteps).toBe(cutWithDatabase ? 2 : 1);
          if (cutDatabaseInode !== undefined) expect((await stat(databasePath)).ino).toBe(cutDatabaseInode);
          expect((await stat(installedBinaryPath)).mtimeMs).toBe(firstInstalledMtime);
          expect(preparedRestorePoints).toEqual([]);
          spawnSync('systemctl', ['--user', 'stop', serviceName]);
          spawnSync('systemctl', ['--user', 'start', serviceName]);
          expect(anonymousSignup).toBe(false);
          expect(await probeAccountFromNewConnection()).toBe(200);
        }
        if (scenario === 'alpha beside stable') {
          expect(new URL(origin).port).not.toBe(String(stablePort));
          expect(await readFile(stableEnvPath, 'utf8')).toBe(stableEnv);
          expect(await readFile(stableShimPath, 'utf8')).toBe('stable server shim');
          expect(await readFile(join(lineHome, 'bin', 'happier-server'), 'utf8')).toBe('server process fixture');
          expect(await readFile(stableStatePath, 'utf8')).toBe(stableState);
          expect(await readFile(stableDatabasePath, 'utf8')).toBe('stable database fixture');
          expect(await readFile(stableUnitPath, 'utf8')).toContain('ExecStart=/fixture/stable/happier-server');
          expect(await readFile(join(root, '.config', 'systemd', 'user', serviceName), 'utf8'))
            .toContain(join(installRoot, 'bin', 'happier-server'));
        }
      } finally {
        if (server.listening) {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      }
    });
  }, 90_000,
);
