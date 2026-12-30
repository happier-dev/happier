import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { afterEach, expect, it, vi } from 'vitest';

import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { withTempDir } from '@/testkit/fs/tempDir';

const remote = vi.hoisted(() => ({ installCli: async (): Promise<string> => { throw new Error('Remote computer is not prepared.'); } }));

// Only the release download is replaced: the "installed" CLI on the other computer is this source tree.
vi.mock('@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap')>(),
  installRemoteCli: async () => { await remote.installCli(); },
}));
vi.mock('@happier-dev/cli-common/systemTasks', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/systemTasks')>(),
  installRemoteFirstPartyComponent: async () => ({ binaryPath: await remote.installCli(), versionId: 'test', source: null }),
}));

const { resolveRelayRuntimeDefaults, writePersonalHomeServerArtifactCapability } = await import('@happier-dev/cli-common/firstPartyRuntime');
const { handleHomeCommand } = await import('../home');

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..');
const target = 'mover@other-computer.example.test';
const homeId = 'srv_moving_home';
const migrationName = '20260903000000_test';
const migrationSql = 'CREATE TABLE TestFixture (id TEXT);';

/** The operating system's service manager: one folder of unit states per computer, real server processes. */
const systemctlScript = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const { spawn } = require('node:child_process');
const args = process.argv.slice(2).filter((arg) => arg !== '--user' && !arg.startsWith('--property'));
const now = args.includes('--now'); const [action, unit] = args.filter((arg) => arg !== '--now');
if (!unit) process.exit(0);
const units = path.join(process.env.HOME, '.config', 'systemd', 'user');
const stateDir = path.join(process.env.HOME, 'service-state'); fs.mkdirSync(stateDir, { recursive: true });
const stateFile = path.join(stateDir, unit + '.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { enabled: false, pid: 0 };
const alive = () => { try { process.kill(state.pid, 0); return state.pid > 0; } catch { return false; } };
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
const interrupt = path.join(process.env.HOME, 'interrupt-relocation');
if (process.env.TEST_RELOCATION_OPERATIONS && fs.existsSync(interrupt)) {
  const expected = action === 'disable' ? 'staged' : action === 'enable' ? 'activating' : '';
  const marker = path.join(process.env.TEST_RELOCATION_OPERATIONS, 'relocation-destination.json');
  if (expected && fs.readFileSync(interrupt, 'utf8') === expected
    && fs.existsSync(marker) && JSON.parse(fs.readFileSync(marker, 'utf8')).status === expected) {
    const lease = JSON.parse(fs.readFileSync(path.join(process.env.TEST_RELOCATION_OPERATIONS, 'lock'), 'utf8'));
    if (lease.pid !== process.ppid) throw new Error('Expected to interrupt the destination CLI holding the operation lease.');
    fs.unlinkSync(interrupt);
    process.kill(lease.pid, 'SIGKILL');
    process.exit(1);
  }
}
const stop = () => { if (alive()) { process.kill(state.pid, 'SIGKILL'); while (fs.existsSync('/proc/' + state.pid) && !/^State:\\s+Z/m.test(fs.readFileSync('/proc/' + state.pid + '/status', 'utf8'))) pause(); } state.pid = 0; };
const start = () => {
  if (alive()) return;
  const definition = fs.readFileSync(path.join(units, unit), 'utf8');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  for (const line of fs.readFileSync(path.join(units, unit.replace(/\\.service$/, '.env')), 'utf8').split('\\n')) {
    const match = line.match(/^([A-Za-z_]\\w*)="(.*)"$/); if (match) env[match[1]] = match[2].replace(/\\\\(.)/g, '$1');
  }
  const command = definition.match(/^ExecStart=(.+)$/m)[1].replaceAll('"', '').split(' ');
  const child = spawn(command[0], command.slice(1), { env, detached: true, stdio: 'ignore' }); state.pid = child.pid; child.unref();
};
if (action !== 'show') fs.appendFileSync(process.env.TEST_EVENT_LOG || path.join(process.env.HOME, 'events.log'), path.basename(process.env.HOME) + ' ' + action + '\\n');
if (action === 'show') {
  const known = fs.existsSync(path.join(units, unit)); const running = alive();
  process.stdout.write(known ? 'LoadState=loaded\\nActiveState=' + (running ? 'active' : 'inactive') + '\\nSubState=' + (running ? 'running' : 'dead') + '\\nUnitFileState=' + (state.enabled ? 'enabled' : 'disabled') + '\\n' : 'LoadState=not-found\\n');
} else if (action === 'enable') { state.enabled = true; if (now) start(); save(); }
else if (action === 'disable') {
  if (fs.existsSync(path.join(process.env.HOME, 'cannot-disable-service'))) process.exit(1);
  state.enabled = false; if (now) stop(); save();
}
else if (action === 'start') { start(); save(); }
else if (action === 'stop') { stop(); save(); }
else if (action === 'restart') { if (fs.existsSync(path.join(process.env.HOME, 'no-services'))) process.exit(1); stop(); start(); save(); }
`;

/** The downloaded server program: its commands and files, without its web API. */
const serverScript = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const http = require('node:http'); const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const env = process.env; const dataDir = env.HAPPIER_SERVER_LIGHT_DATA_DIR;
const databasePath = path.join(dataDir, 'happier-server-light.sqlite');
const facts = () => { const db = new DatabaseSync(databasePath); try { return {
  authenticated: true, homeServerIdentityId: db.prepare('SELECT value FROM SimpleCache WHERE key = ?').get('server.identity.v1').value,
  accountCount: db.prepare('SELECT count(*) AS n FROM Account').get().n, sessionCount: db.prepare('SELECT count(*) AS n FROM Session').get().n }; } finally { db.close(); } };
if (process.argv.includes('--migrate-only')) {
  const staged = path.join(env.HAPPIER_SERVER_LIGHT_DB_DIR || dataDir, 'home.sqlite');
  if (fs.existsSync(staged) || fs.existsSync(databasePath)) process.exit(0);
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec('CREATE TABLE SimpleCache (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE Account (id TEXT PRIMARY KEY); CREATE TABLE Session (id TEXT PRIMARY KEY)');
  db.exec('CREATE TABLE _prisma_migrations (migration_name TEXT NOT NULL, checksum TEXT NOT NULL, finished_at TEXT, rolled_back_at TEXT)');
  db.prepare('INSERT INTO _prisma_migrations VALUES (?, ?, ?, NULL)').run(${JSON.stringify(migrationName)}, createHash('sha256').update(${JSON.stringify(migrationSql)}).digest('hex'), new Date().toISOString());
  db.close();
} else if (process.argv.includes('--attest-personal-home-readiness')) { console.log(JSON.stringify(facts())); }
else if (process.argv.includes('--materialize-iroh-endpoint-descriptor')) {
  const revision = Number(process.argv.find((arg) => arg.startsWith('--source-descriptor-revision=')).split('=')[1]) + 1;
  console.log(JSON.stringify({ status: 'ready', connectionDescriptor: { v: 1, homeServerIdentityId: facts().homeServerIdentityId,
    canonicalServerUrl: env.HAPPIER_CANONICAL_SERVER_URL, revision, endpoints: [{ kind: 'iroh', endpointId: 'd'.repeat(64) }] } }));
} else {
  const db = new DatabaseSync(databasePath); db.prepare('INSERT OR IGNORE INTO SimpleCache VALUES (?, ?)').run('server.identity.v1', 'srv_first_start'); db.close();
  const secret = path.join(dataDir, 'handy-master-secret.txt'); if (!fs.existsSync(secret)) fs.writeFileSync(secret, 'first-start-secret');
  const port = Number(env.PORT);
  http.createServer((_request, response) => response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')).listen(port, '127.0.0.1', () => {
    if (env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH) fs.writeFileSync(env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH, JSON.stringify({
      nonce: env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE, pid: process.pid, host: '127.0.0.1', port, personalHomeReadiness: facts() }));
  });
}
`;

async function pickPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function withTwoComputers(run: (computers: Readonly<{
  sourceHome: string; otherHome: string; canonicalServerUrl: string; descriptor: Record<string, unknown>;
  events: () => Promise<string[]>; systemctl: (home: string, ...args: string[]) => string;
  seedHome: (home: string, identity: string) => Promise<void>;
}>) => Promise<void>): Promise<void> {
  await withTempDir('happier-home-over-ssh-', async (root) => {
    const sourceHome = join(root, 'source');
    const otherHome = join(root, 'other');
    const commandsDir = join(root, 'commands');
    const payloadRoot = join(root, 'download');
    const eventLog = join(root, 'events.log');
    const canonicalServerUrl = `http://127.0.0.1:${await pickPort()}`;
    const remotePath = [commandsDir, dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter);
    const destinationDataDir = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome }).dataDir;
    for (const directory of [sourceHome, otherHome, commandsDir, join(root, 'tmp')]) await mkdir(directory, { recursive: true });

    await mkdir(join(payloadRoot, 'prisma', 'sqlite', 'migrations', migrationName), { recursive: true });
    await writeFile(join(payloadRoot, 'prisma', 'sqlite', 'migrations', migrationName, 'migration.sql'), migrationSql);
    await writeFile(join(payloadRoot, 'happier-server'), serverScript, { mode: 0o755 });
    await writePersonalHomeServerArtifactCapability(payloadRoot);

    await writeFile(join(commandsDir, 'systemctl'), systemctlScript, { mode: 0o755 });
    await writeFile(join(commandsDir, 'ssh-keyscan'),
      '#!/bin/sh\necho "other-computer.example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJ7W3nQ5k8bZr2XG7x6J2m5z8v1Yb0c4d3e2f1a0b9c8"\n', { mode: 0o755 });
    await writeFile(join(otherHome, '.bash_profile'), `export PATH='${remotePath}'\n`);
    await writeFile(join(commandsDir, 'ssh'), `#!/bin/bash
while [ "$#" -gt 0 ] && [ "$1" != '${target}' ]; do shift; done
shift
case "$*" in
  *relocation-destination*stage*--prepare-upload*) ;;
  *relocation-destination*stage*--bundle-sha256*)
    if [ ! -e '${join(otherHome, 'previous-server.env')}' ]; then
      cp '${join(resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome }).configDir, 'server.env')}' '${join(otherHome, 'previous-server.env')}'
    fi ;;
esac
case "$*" in
  *relocation-destination*status*)
    if [ -f '${join(otherHome, 'before-stage-interrupted')}' ]; then exit 255; fi
    step='destination status' ;;
  *relocation-destination*stage*--bundle-sha256*)
    if [ -f '${join(otherHome, 'before-stage-interrupted')}' ]; then exit 255; fi ;;
  *relay*host*install*) step='destination install' ;;
  *) step='' ;;
esac
cd '${otherHome}'
case "$*" in
  *relocation-destination*cleanup-upload*|*relocation-destination*abort*)
    if [ -f interrupt-upload-cleanup ]; then
      case "$(cat interrupt-upload-cleanup)" in
        disconnected) exit 255 ;;
        attention)
          [[ "$*" =~ --operation-id[^a-z0-9]*([a-z0-9-]+) ]] || exit 1
          echo 'upload cleanup attention' >> '${eventLog}'
          printf '{"kind":"personal_home_task_result","protocolVersion":1,"result":{"protocolVersion":1,"taskId":"cleanup","ok":true,"data":{"operationId":"%s","transferCleanupNeedsAttention":true}}}\\n' "\${BASH_REMATCH[1]}"
          exit 0 ;;
      esac
    fi ;;
  *relocation-destination*commit*)
    if [ -f interrupt-relocation ] && [ "$(cat interrupt-relocation)" = published ]; then
      rm interrupt-relocation
      exit 1
    fi ;;
esac
env -i HOME='${otherHome}' PATH='${remotePath}' TMPDIR='${join(root, 'tmp')}' TEST_EVENT_LOG='${eventLog}' \\
  TEST_RELOCATION_OPERATIONS='${join(destinationDataDir, '.operations')}' \\
  HAPPIER_TEST_FIRST_PARTY_PAYLOAD_ROOT='${payloadRoot}' HAPPIER_TEST_FIRST_PARTY_PAYLOAD_VERSION_ID='0.3.0-test' sh -c "$*"
status=$?
if [ -n "$step" ]; then echo "$step $status" >> '${eventLog}'; fi
exit $status
`, { mode: 0o755 });
    await writeFile(join(commandsDir, 'scp'), `#!/bin/bash
from="\${@: -2:1}"; to="\${@: -1}"
cp "\${from#${target}:}" "\${to#${target}:}" || exit $?
case "$to" in
  '${target}:'*)
    if [ -f '${join(otherHome, 'interrupt-before-stage')}' ]; then
      : > '${join(otherHome, 'before-stage-interrupted')}'
    fi
    if [ -f '${join(otherHome, 'interrupt-after-copy')}' ]; then exit 1; fi ;;
esac
`, { mode: 0o755 });
    remote.installCli = async () => {
      await writeFile(join(otherHome, 'cli-installs'), 'install\n', { flag: 'a' });
      const binaryPath = join(otherHome, '.happier', 'cli', 'current', 'happier');
      await mkdir(dirname(binaryPath), { recursive: true });
      await writeFile(binaryPath, `#!/bin/sh
exec '${process.execPath}' --conditions=happier-source --import '${join(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs')}' '${join(repoRoot, 'apps/cli/src/index.ts')}' "$@"
`, { mode: 0o755 });
      return binaryPath;
    };

    vi.stubEnv('HOME', sourceHome);
    vi.stubEnv('HAPPIER_HOME_DIR', join(sourceHome, 'cli'));
    vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', undefined);
    vi.stubEnv('HAPPIER_SERVER_URL', undefined);
    vi.stubEnv('HAPPIER_WEBAPP_URL', undefined);
    vi.stubEnv('TEST_EVENT_LOG', eventLog);
    vi.stubEnv('PATH', [commandsDir, process.env.PATH].join(delimiter));
    (await import('@/configuration')).reloadConfiguration();

    const systemctl = (home: string, ...args: string[]) => spawnSync(join(commandsDir, 'systemctl'), ['--user', ...args],
      { encoding: 'utf8', env: { ...process.env, HOME: home, TEST_EVENT_LOG: join(root, 'setup.log') } }).stdout;
    const seedHome = async (home: string, identity: string) => {
      const defaults = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: home });
      const units = join(home, '.config', 'systemd', 'user');
      for (const directory of [defaults.configDir, defaults.dataDir, join(defaults.dataDir, 'files'), join(defaults.dataDir, 'private-files'), units]) await mkdir(directory, { recursive: true });
      await cp(payloadRoot, join(defaults.installRoot, 'bin'), { recursive: true });
      await writeFile(join(defaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.3.0-test', purpose: { kind: 'personal-home', canonicalServerUrl } }));
      const env = {
        PORT: new URL(canonicalServerUrl).port, HAPPIER_SERVER_HOST: '127.0.0.1', HAPPIER_CANONICAL_SERVER_URL: canonicalServerUrl,
        HAPPIER_SERVER_LIGHT_DATA_DIR: defaults.dataDir, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain', AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
      };
      await writeFile(join(defaults.configDir, 'server.env'), Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(''));
      await writeFile(join(units, `${defaults.serviceName}.env`), Object.entries({ ...env,
        HAPPIER_SERVER_STARTUP_RECEIPT_PATH: join(defaults.dataDir, 'startup-receipt.json'), HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: 'seeded' })
        .map(([key, value]) => `${key}="${value}"\n`).join(''));
      await writeFile(join(units, `${defaults.serviceName}.service`), `[Service]\nExecStart=${join(defaults.installRoot, 'bin', 'happier-server')}\n`);
      await writeFile(join(defaults.dataDir, 'handy-master-secret.txt'), `${identity}-secret`);
      await writeFile(join(defaults.dataDir, 'files', 'photo.txt'), `${identity}-file`);
      const database = new DatabaseSync(join(defaults.dataDir, 'happier-server-light.sqlite'));
      database.exec('CREATE TABLE SimpleCache (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE Account (id TEXT PRIMARY KEY); CREATE TABLE Session (id TEXT PRIMARY KEY)');
      database.exec('CREATE TABLE _prisma_migrations (migration_name TEXT NOT NULL, checksum TEXT NOT NULL, finished_at TEXT, rolled_back_at TEXT)');
      database.prepare('INSERT INTO SimpleCache VALUES (?, ?)').run('server.identity.v1', identity);
      database.prepare('INSERT INTO Account VALUES (?)').run('owner');
      database.prepare('INSERT INTO Session VALUES (?)').run('session');
      database.prepare('INSERT INTO _prisma_migrations VALUES (?, ?, ?, NULL)')
        .run(migrationName, createHash('sha256').update(migrationSql).digest('hex'), '2026-09-03T00:00:00.000Z');
      database.close();
    };
    try {
      await run({ sourceHome, otherHome, canonicalServerUrl, seedHome, systemctl,
        descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl, revision: 4, endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64) }] },
        events: async () => (await readFile(eventLog, 'utf8').catch(() => '')).split('\n').filter(Boolean) });
    } finally {
      for (const home of [sourceHome, otherHome]) {
        for (const file of await readdir(join(home, 'service-state')).catch(() => [])) systemctl(home, 'stop', file.replace(/\.json$/u, ''));
      }
    }
  });
}

async function runHome(args: string[]): Promise<Record<string, unknown>> {
  const output = captureConsoleLogAndMuteStdout();
  try {
    await handleHomeCommand([...args, '--json', '--channel', 'stable', '--mode', 'user']);
    return JSON.parse(output.logs.join('\n').trim().split('\n').at(-1) ?? '') as Record<string, unknown>;
  } finally {
    output.restore();
  }
}

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform !== 'linux')('moves a Home to a computer that never had one, then deletes it there', async () => {
  await withTwoComputers(async ({ sourceHome, otherHome, canonicalServerUrl, descriptor, events, systemctl, seedHome }) => {
    const defaults = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: sourceHome });
    const other = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome });
    const unit = `${defaults.serviceName}.service`;
    await seedHome(sourceHome, homeId);
    systemctl(sourceHome, 'enable', '--now', unit);
    const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });

    await expect(runHome(['relocate', '--target', target, '--yes'])).resolves.toMatchObject({
      ok: true, kind: 'personal_home_relocation',
      data: { status: 'committed', publishedDescriptor: { homeServerIdentityId: homeId, canonicalServerUrl, revision: 5 } },
    });

    const log = await events();
    expect(log[0]).toBe('destination status 0');
    expect(log.findIndex((line) => line.startsWith('source '))).toBeGreaterThan(0);
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=inactive');
    expect(systemctl(otherHome, 'show', unit)).toContain('ActiveState=active');
    expect(JSON.parse(await readFile(join(other.installRoot, 'self-host-state.json'), 'utf8')).purpose)
      .toEqual({ kind: 'personal-home', canonicalServerUrl });
    await expect(readFile(join(other.dataDir, 'handy-master-secret.txt'), 'utf8')).resolves.toBe(`${homeId}-secret`);
    await expect(readFile(join(other.dataDir, 'files', 'photo.txt'), 'utf8')).resolves.toBe(`${homeId}-file`);
    const moved = new DatabaseSync(join(other.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
    expect(moved.prepare('SELECT value FROM SimpleCache').get()).toEqual({ value: homeId });
    expect(moved.prepare('SELECT id FROM Account').all()).toEqual([{ id: 'owner' }]);
    moved.close();

    await expect(readdir(join(other.dataDir, '.operations'))).resolves.not.toContain('restore-journal.json');
    expect((await readdir(other.configDir)).some((name) => name.endsWith('.restore-rollback'))).toBe(false);
    expect((await readdir(other.dataDir)).some((name) => name.includes('.restore-rollback-'))).toBe(false);
    expect((await readdir(dirname(other.dataDir))).some((name) => name.startsWith(`${basename(other.dataDir)}.restore-stage-`))).toBe(false);

    await expect(runHome(['erase', '--ssh', target, '--yes'])).resolves.toMatchObject({
      ok: true, data: { action: 'personalHome.erase', personalHome: { stoppedRunningHome: true } },
    });
    expect(existsSync(join(other.dataDir, 'happier-server-light.sqlite'))).toBe(false);
  });
}, 240_000);

it.skipIf(process.platform !== 'linux')('returns to the original Home after inspecting a staged destination, with repeatable abort', async () => {
  await withTwoComputers(async ({ sourceHome, otherHome, descriptor, systemctl, seedHome }) => {
    const source = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: sourceHome });
    const other = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome });
    const unit = `${source.serviceName}.service`;
    const configPath = join(other.configDir, 'server.env');
    const photoPath = join(other.dataDir, 'files', 'photo.txt');
    const databasePath = join(other.dataDir, 'happier-server-light.sqlite');
    await seedHome(sourceHome, homeId);
    systemctl(sourceHome, 'enable', '--now', unit);
    const { adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile } = await import('@/server/serverProfiles');
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });

    const disableFailure = join(sourceHome, 'cannot-disable-service');
    await writeFile(disableFailure, '');
    try {
      const failure: unknown = await runHome(['relocate', '--target', target, '--yes']).catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'system_task_failed', message: expect.stringContaining('Failed to quarantine the Home') });
    } finally {
      await unlink(disableFailure);
    }
    expect((await getActiveServerProfile()).homeConnectionDescriptor).toEqual(descriptor);
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=inactive');
    await expect(readFile(photoPath, 'utf8')).resolves.toBe(`${homeId}-file`);
    const previousSettings = await readFile(join(otherHome, 'previous-server.env'));
    expect(await readFile(configPath)).not.toEqual(previousSettings);
    const { result } = await runHome(['status']);
    const { operationId } = (result as { data: { relocationRecovery: { operationId: string } } }).data.relocationRecovery;
    const destinationCommand = (action: 'status' | 'abort') => {
      expect(operationId).toMatch(/^[a-z0-9-]+$/u);
      const binary = join(otherHome, '.happier', 'cli', 'current', 'happier');
      const result = spawnSync('ssh', [target, `'${binary}' home relocation-destination ${action} --operation-id ${operationId} --json --channel stable --mode user`], { encoding: 'utf8' });
      expect(result.status, result.error?.message ?? result.stderr).toBe(0);
      return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '') as unknown;
    };
    expect(destinationCommand('status')).toMatchObject({ result: { ok: true, data: { status: 'quarantined' } } });

    await expect(runHome(['relocate', '--target', target, '--recovery-action', 'return_to_source', '--yes'])).resolves.toMatchObject({
      ok: true, data: { status: 'returned', publishedDescriptor: descriptor },
    });
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=active');
    expect(systemctl(otherHome, 'show', unit)).toContain('ActiveState=inactive');
    await expect(readFile(configPath)).resolves.toEqual(previousSettings);
    await expect(stat(photoPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(other.dataDir, 'handy-master-secret.txt'), 'utf8')).resolves.toBe('first-start-secret');
    const restored = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(restored.prepare('SELECT id FROM Account').all()).toEqual([]);
      expect(restored.prepare('SELECT value FROM SimpleCache').get()).toEqual({ value: 'srv_first_start' });
    } finally {
      restored.close();
    }
    expect(destinationCommand('abort')).toMatchObject({ result: { ok: true, data: { status: 'aborted' } } });
    await expect(readFile(configPath)).resolves.toEqual(previousSettings);
    await expect(stat(photoPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
}, 240_000);

it.skipIf(process.platform !== 'linux').each(['another Home', 'an unfinished restore'] as const)(
  'leaves the Home running when the other computer holds %s',
  async (occupant) => {
    await withTwoComputers(async ({ sourceHome, otherHome, descriptor, events, systemctl, seedHome }) => {
      const other = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome });
      const unit = `${other.serviceName}.service`;
      await seedHome(sourceHome, homeId);
      systemctl(sourceHome, 'enable', '--now', unit);
      if (occupant === 'another Home') await seedHome(otherHome, 'srv_other_home');
      else {
        await mkdir(join(other.dataDir, '.operations'), { recursive: true });
        await writeFile(join(other.dataDir, '.operations', 'restore-journal.json'), '{"phase":"preserving"}\n');
      }
      const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
      await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });

      await expect(runHome(['relocate', '--target', target, '--yes'])).rejects.toThrow();
      expect(await events()).toEqual(['destination status 1']);
      expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=active');
      if (occupant === 'another Home') await expect(stat(join(other.dataDir, 'files', 'photo.txt'))).resolves.toBeDefined();
    });
  }, 120_000,
);

it.skipIf(process.platform !== 'linux')('finishes reading the published Home and returns it after cancellation during quarantine', async () => {
  await withTwoComputers(async ({ sourceHome, otherHome, descriptor, events, systemctl, seedHome }) => {
    const source = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: sourceHome });
    const other = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome });
    const unit = `${source.serviceName}.service`;
    const operationId = 'mover_cancel_quarantine';
    await seedHome(sourceHome, homeId);
    systemctl(sourceHome, 'enable', '--now', unit);
    const { adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile } = await import('@/server/serverProfiles');
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });

    const { EventEmitter, on } = await import('node:events');
    const { SYSTEM_TASK_PROTOCOL_VERSION } = await import('@happier-dev/protocol');
    const { runHsetupCli } = await import('../../../../../bootstrap/src/bin/hsetup');
    const { createLiveRemoteSshManageHostTaskKind } = await import('@/capabilities/systemTasks/ssh/liveRemoteSshBootstrap');
    const kind = 'remote.ssh.manageHost.v1';
    const signals = new EventEmitter();
    const input = new EventEmitter();
    const answers = on(input, 'answer');
    const output: Record<string, unknown>[] = [];
    let wasQuarantinedAtReadback = false;
    try {
      const exit = await runHsetupCli(['system-tasks', 'run', '--spec-json', JSON.stringify({
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        kind,
        params: {
          action: 'personalHome.relocate', channel: 'stable', relayRuntime: { channel: 'stable', mode: 'user' },
          personalHomeRelocation: { operationId, destinationMachineId: target, sourceDescriptorRevision: 4 },
          ssh: { target, auth: 'agent' },
        },
      })], {
        processObject: signals,
        interactiveKinds: { [kind]: createLiveRemoteSshManageHostTaskKind() },
        stdin: {
          readAll: async () => '',
          readLine: async () => (await answers.next()).value?.[0] ?? null,
        },
        stdout: { write(chunk) {
          const event = JSON.parse(chunk) as Record<string, unknown>;
          output.push(event);
          if (event.stepId === 'ssh.hostTrust') input.emit('answer', JSON.stringify({ trusted: true }));
          if (event.stepId === 'personal_home.quarantining_source') signals.emit('SIGTERM');
          if (event.stepId === 'personal_home.read_relocation_descriptor') {
            wasQuarantinedAtReadback = systemctl(sourceHome, 'show', unit).includes('UnitFileState=disabled');
            void getActiveServerProfile().then((profile) => {
              input.emit('answer', JSON.stringify({ descriptor: profile.homeConnectionDescriptor }));
            }, () => input.emit('answer', null));
          }
        } },
        stderr: { write: (chunk) => { throw new Error(chunk); } },
      });
      expect(output).toContainEqual(expect.objectContaining({
        type: 'prompt',
        stepId: 'personal_home.read_relocation_descriptor',
        data: expect.objectContaining({ operationId, homeServerIdentityId: homeId }),
      }));
      expect(wasQuarantinedAtReadback).toBe(true);
      expect(exit).toBe(143);
      expect(output.at(-1)).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    } finally {
      await answers.return();
    }
    expect(await events()).toContain('source disable');
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=active');
    expect(systemctl(otherHome, 'show', unit)).toContain('ActiveState=inactive');
    expect((await getActiveServerProfile()).homeConnectionDescriptor).toMatchObject(descriptor);
    expect(JSON.parse(await readFile(join(source.dataDir, '.operations', 'relocation-source.json'), 'utf8')))
      .toMatchObject({ operationId, phase: 'returned_to_source' });
    expect(await readFile(join(source.dataDir, 'files', 'photo.txt'), 'utf8')).toBe(`${homeId}-file`);
    expect(JSON.parse(await readFile(join(other.dataDir, '.operations', 'relocation-destination.json'), 'utf8')))
      .toMatchObject({ operationId, status: 'aborted' });
  });
}, 240_000);

it.skipIf(process.platform !== 'linux').each([
  { interruption: 'staged', sourcePhase: 'source_reserved', destinationStatus: 'staged' },
  { interruption: 'activating', sourcePhase: 'destination_published', destinationStatus: 'activating' },
  { interruption: 'published', sourcePhase: 'destination_published', destinationStatus: 'quarantined' },
] as const)('finishes the same move after interruption at $interruption', async ({ interruption, sourcePhase, destinationStatus }) => {
  await withTwoComputers(async ({ sourceHome, otherHome, descriptor, events, systemctl, seedHome }) => {
    const source = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: sourceHome });
    const other = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome });
    const unit = `${source.serviceName}.service`;
    const sourceMarkerPath = join(source.dataDir, '.operations', 'relocation-source.json');
    const destinationMarkerPath = join(other.dataDir, '.operations', 'relocation-destination.json');
    const interrupt = join(otherHome, 'interrupt-relocation');
    await seedHome(sourceHome, homeId);
    systemctl(sourceHome, 'enable', '--now', unit);
    const { adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile } = await import('@/server/serverProfiles');
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });

    await writeFile(interrupt, interruption);
    await expect(runHome(['relocate', '--target', target, '--yes'])).rejects.toMatchObject({ personalHomeTaskFailure: true });
    await expect(stat(interrupt)).rejects.toMatchObject({ code: 'ENOENT' });
    const sourceMarker = JSON.parse(await readFile(sourceMarkerPath, 'utf8')) as { operationId: string; phase: string };
    expect(sourceMarker.phase).toBe(sourcePhase);
    expect(JSON.parse(await readFile(destinationMarkerPath, 'utf8'))).toMatchObject({
      operationId: sourceMarker.operationId, status: destinationStatus,
    });
    const descriptorBeforeFinish = (await getActiveServerProfile()).homeConnectionDescriptor;
    expect(descriptorBeforeFinish?.revision).toBe(sourcePhase === 'source_reserved' ? 4 : 5);
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=inactive');
    const eventsBeforeFinish = await events();
    const cliInstallsBeforeFinish = await readFile(join(otherHome, 'cli-installs'), 'utf8');
    expect(eventsBeforeFinish.filter((line) => line.startsWith('destination install '))).toEqual(['destination install 0']);

    if (sourcePhase === 'destination_published') {
      await expect(runHome(['relocate', '--target', target, '--recovery-action', 'return_to_source', '--yes']))
        .rejects.toMatchObject({ code: 'relocation_recovery_action_unavailable' });
    }
    await expect(runHome(['relocate', '--target', target, '--recovery-action', 'finish_move', '--yes']))
      .resolves.toMatchObject({ ok: true, data: {
        status: 'committed',
        operationId: sourceMarker.operationId,
        publishedDescriptor: sourcePhase === 'destination_published' ? descriptorBeforeFinish : { revision: 5 },
      } });
    expect(JSON.parse(await readFile(destinationMarkerPath, 'utf8'))).toMatchObject({
      operationId: sourceMarker.operationId, status: 'active',
    });
    const recoveryEvents = (await events()).slice(eventsBeforeFinish.length);
    expect(await readFile(join(otherHome, 'cli-installs'), 'utf8')).toBe(cliInstallsBeforeFinish);
    expect(recoveryEvents.filter((line) => /^(destination install |source (?:start|restart|enable)$)/u.test(line))).toEqual([]);
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=inactive');
    expect(systemctl(otherHome, 'show', unit)).toContain('ActiveState=active');
  });
}, 240_000);

it.skipIf(process.platform !== 'linux')('cleans SSH backup uploads beside an active move and preserves results when cleanup fails', async () => {
  await withTwoComputers(async ({ sourceHome, otherHome, descriptor, events, systemctl, seedHome }) => {
    const source = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: sourceHome });
    const destination = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome });
    const root = dirname(sourceHome);
    const foreignArchive = join(root, 'foreign.tar');
    const archive = join(root, 'original.tar');
    const differentHomeId = 'srv_different_home';
    await seedHome(sourceHome, differentHomeId);
    await runHome(['backup', '--output', foreignArchive]);

    const database = new DatabaseSync(join(source.dataDir, 'happier-server-light.sqlite'));
    try {
      database.prepare('UPDATE SimpleCache SET value = ? WHERE key = ?').run(homeId, 'server.identity.v1');
    } finally {
      database.close();
    }
    await writeFile(join(source.dataDir, 'files', 'photo.txt'), 'original data');
    systemctl(sourceHome, 'enable', '--now', `${source.serviceName}.service`);
    await runHome(['backup', '--output', archive]);
    const originalArchiveDigest = createHash('sha256').update(await readFile(archive)).digest('hex');
    const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });
    await expect(runHome(['relocate', '--target', target, '--yes'])).resolves.toMatchObject({ ok: true, data: { status: 'committed' } });

    const markerPath = join(destination.dataDir, '.operations', 'relocation-destination.json');
    const marker = await readFile(markerPath);
    const uploads = join(root, 'tmp', 'happier-personal-home-relocation');
    const photo = join(destination.dataDir, 'files', 'photo.txt');
    const verify = () => runHome(['verify-backup', '--ssh', target, archive, '--yes']);
    const restore = (path: string) => runHome(['restore', '--ssh', target, path, '--yes']);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const verified = await verify().catch((error: unknown) => error);
      expect.soft(verified).toMatchObject({ ok: true, data: { personalHome: { identityMatchesCurrentHome: 'match' } } });
      expect.soft(await readdir(uploads)).toEqual([]);
      expect.soft(await readFile(markerPath)).toEqual(marker);

      await writeFile(photo, 'changed after the backup');
      const restored = await restore(archive).catch((error: unknown) => error);
      expect.soft(restored).toMatchObject({ ok: true, data: { personalHome: { outcome: 'restored' } } });
      expect.soft(await readFile(photo, 'utf8')).toBe('original data');
      expect.soft(await readdir(uploads)).toEqual([]);
      expect.soft(await readFile(markerPath)).toEqual(marker);
      expect.soft(warning).not.toHaveBeenCalled();

      for (const fault of ['disconnected', 'attention']) {
        await writeFile(join(otherHome, 'interrupt-upload-cleanup'), fault);
        const verification = await verify().catch((error: unknown) => error);
        expect.soft(verification).toMatchObject({ ok: true, data: { personalHome: {
          identityMatchesCurrentHome: 'match', transferCleanupNeedsAttention: true,
        } } });
        expect.soft(warning).toHaveBeenLastCalledWith(expect.stringContaining('transfer cleanup'));
        warning.mockClear();

        await writeFile(photo, 'changed after the backup');
        const restoredWithWarning = await restore(archive).catch((error: unknown) => error);
        expect.soft(restoredWithWarning).toMatchObject({ ok: true, data: { personalHome: {
          outcome: 'restored', transferCleanupNeedsAttention: true,
        } } });
        expect.soft(await readFile(photo, 'utf8')).toBe('original data');
        expect.soft(warning).toHaveBeenLastCalledWith(expect.stringContaining('transfer cleanup'));
        warning.mockClear();

        const refusal = await restore(foreignArchive).catch((error: unknown) => error);
        expect.soft(refusal).toMatchObject({ code: 'identity_mismatch' });
        expect.soft(warning).toHaveBeenLastCalledWith(expect.stringContaining('transfer cleanup'));
        warning.mockClear();
        expect.soft(await readFile(markerPath)).toEqual(marker);
        expect.soft(await readFile(photo, 'utf8')).toBe('original data');
      }
      expect((await events()).filter((line) => line === 'upload cleanup attention')).toHaveLength(3);
      expect(createHash('sha256').update(await readFile(archive)).digest('hex')).toBe(originalArchiveDigest);
    } finally {
      warning.mockRestore();
    }
  });
}, 240_000);

it.skipIf(process.platform !== 'linux').each([
  'explicit Return',
  'automatic rollback',
] as const)('moves again to the same computer after returning the first move and cleaning the next upload (%s)', async (recovery) => {
  await withTwoComputers(async ({ sourceHome, otherHome, descriptor, events, systemctl, seedHome }) => {
    const source = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: sourceHome });
    const destination = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: otherHome });
    const unit = `${source.serviceName}.service`;
    await seedHome(sourceHome, homeId);
    systemctl(sourceHome, 'enable', '--now', unit);
    const { adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile } = await import('@/server/serverProfiles');
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });

    const disableFailure = join(sourceHome, 'cannot-disable-service');
    await writeFile(disableFailure, '');
    try {
      await expect(runHome(['relocate', '--target', target, '--yes'])).rejects.toThrow('Failed to quarantine the Home');
    } finally {
      await unlink(disableFailure);
    }
    const returned = await runHome(['relocate', '--target', target, '--recovery-action', 'return_to_source', '--yes']);
    expect(returned).toMatchObject({ ok: true, data: { status: 'returned' } });
    const { operationId } = returned.data as { operationId: string };
    expect(operationId).toMatch(/^[a-z0-9-]+$/u);
    const destinationCommand = (command: string) => {
      const binary = join(otherHome, '.happier', 'cli', 'current', 'happier');
      const result = spawnSync('ssh', [target, `'${binary}' home relocation-destination ${command} --operation-id ${operationId} --json --channel stable --mode user`], { encoding: 'utf8' });
      expect(result.status, result.error?.message ?? result.stderr).toBe(0);
      return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '') as unknown;
    };
    expect(destinationCommand('status')).toMatchObject({ result: { ok: true, data: { operationId, status: 'aborted' } } });

    // A surviving, exact upload reservation holds the previous operation open for cleanup.
    expect(destinationCommand('stage --prepare-upload')).toMatchObject({ result: { ok: true, data: { operationId } } });
    const beforeBlockedMove = (await events()).length;
    await expect(runHome(['relocate', '--target', target, '--yes'])).rejects.toThrow();
    expect((await events()).slice(beforeBlockedMove)).toEqual(['destination status 1']);
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=active');
    expect((await getActiveServerProfile()).homeConnectionDescriptor).toEqual(descriptor);
    expect(destinationCommand('abort')).toMatchObject({ result: { ok: true, data: { operationId, status: 'aborted' } } });

    const uploads = join(dirname(sourceHome), 'tmp', 'happier-personal-home-relocation');
    const destinationMarker = join(destination.dataDir, '.operations', 'relocation-destination.json');
    const firstDestinationMarker = await readFile(destinationMarker);
    const fault = join(otherHome, recovery === 'explicit Return' ? 'interrupt-before-stage' : 'interrupt-after-copy');
    await writeFile(fault, '');
    const interruption = await runHome(['relocate', '--target', target, '--yes']).catch((error: unknown) => error);
    await unlink(fault);
    expect(interruption).toBeInstanceOf(Error);

    if (recovery === 'explicit Return') {
      const dropped = join(otherHome, 'before-stage-interrupted');
      expect(existsSync(dropped), String(interruption)).toBe(true);
      await unlink(dropped);
      const reservations = await readdir(uploads);
      expect(reservations).toHaveLength(1);
      expect((await stat(join(uploads, reservations[0]!, 'bundle.tar'))).size).toBeGreaterThan(0);
      expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=inactive');
      const recoveryResult = await runHome(['relocate', '--target', target, '--recovery-action', 'return_to_source', '--yes']);
      expect(recoveryResult).toMatchObject({ ok: true, data: { status: 'returned' } });
      expect(recoveryResult.data).not.toMatchObject({ operationId });
    }
    expect(await readFile(destinationMarker)).toEqual(firstDestinationMarker);
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=active');
    expect(await readdir(uploads)).toEqual([]);

    const beforeSecondMove = (await events()).length;
    const moved = await runHome(['relocate', '--target', target, '--yes']);
    expect(moved).toMatchObject({ ok: true, data: { status: 'committed', publishedDescriptor: { homeServerIdentityId: homeId, revision: 5 } } });
    expect(moved.data).not.toMatchObject({ operationId });
    expect((await events()).slice(beforeSecondMove)).not.toContain('destination install 0');
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=inactive');
    expect(systemctl(otherHome, 'show', unit)).toContain('ActiveState=active');
    await expect(readFile(join(destination.dataDir, 'files', 'photo.txt'), 'utf8')).resolves.toBe(`${homeId}-file`);
  });
}, 240_000);

it.skipIf(process.platform !== 'linux')('starts the Home again when the other computer cannot run it', async () => {
  await withTwoComputers(async ({ sourceHome, otherHome, descriptor, events, systemctl, seedHome }) => {
    const unit = `${resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'stable', homeDir: sourceHome }).serviceName}.service`;
    await seedHome(sourceHome, homeId);
    systemctl(sourceHome, 'enable', '--now', unit);
    await writeFile(join(otherHome, 'no-services'), '');
    const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: descriptor as never, observation: 'exact', createIfMissing: true, suggestedName: 'My Home', use: true });

    await expect(runHome(['relocate', '--target', target, '--yes'])).rejects.toThrow();
    const log = await events();
    expect(log).toContain('source stop');
    expect(log.some((line) => /^destination install [1-9]/u.test(line))).toBe(true);
    expect(systemctl(sourceHome, 'show', unit)).toContain('ActiveState=active');
  });
}, 180_000);

it.skipIf(process.platform !== 'linux')('inspects an interrupted restore and rolls it back only with approval', async () => {
  await withTwoComputers(async ({ sourceHome, canonicalServerUrl, seedHome }) => {
    const runtime = { channel: 'stable', mode: 'user' } as const;
    await seedHome(sourceHome, homeId);
    const { resolveCanonicalPersonalHomeRuntimeLayout } = await import('@happier-dev/cli-common/firstPartyRuntime/personalHome/productionAdapters');
    const { SYSTEM_TASK_PROTOCOL_VERSION } = await import('@happier-dev/protocol');
    const { getLiveSystemTasksRunnerAdapter } = await import('@/capabilities/systemTasks/liveSystemTasksRunner');
    const { runSystemTaskToCompletion } = await import('../systemTaskCliRunner');
    const layout = await resolveCanonicalPersonalHomeRuntimeLayout({ ...runtime, homeDir: sourceHome });
    const id = '00000000-0000-4000-8000-000000000071';
    const stage = `${layout.dataDir}.restore-stage-${process.pid}-${id}`;
    const journalPath = join(layout.dataDir, '.operations', 'restore-journal.json');
    const previousBytes = await readFile(layout.masterSecretPath);
    const promotedBytes = Buffer.from('new Home secret');
    const rollbackPath = `${layout.masterSecretPath}.restore-rollback-${id}`;
    const entries = [
      [layout.databasePath, 'database/home.sqlite'],
      [layout.publicFilesDir, 'files/public'],
      [layout.privateFilesDir, 'files/private'],
      [layout.masterSecretPath, 'secrets/handy-master-secret.txt'],
      [layout.storageKeyringPath, 'secrets/server-storage-keyring.json'],
      [layout.authKeyringPath, 'secrets/server-auth-keyring.json'],
      [layout.derivedDataDir, 'derived'],
    ].map(([target, source]) => ({
      target,
      source: join(stage, source!),
      rollback: `${target}.restore-rollback-${id}`,
      hadTarget: existsSync(target!),
      state: target === layout.masterSecretPath ? 'promoting' : 'untouched',
    }));
    await mkdir(stage);
    await mkdir(dirname(journalPath), { recursive: true });
    await writeFile(rollbackPath, previousBytes);
    await writeFile(layout.masterSecretPath, promotedBytes);
    const journal = JSON.stringify({ version: 2, phase: 'promoting', stage, wasRunning: false, entries });
    await writeFile(journalPath, journal);

    await expect(runHome(['status'])).resolves.toMatchObject({
      result: { ok: true, data: {
        purpose: { kind: 'personal-home', canonicalServerUrl },
        restoreRecovery: { status: 'rollback_available', phase: 'promoting' },
      } },
    });

    const liveRunner = getLiveSystemTasksRunnerAdapter({ personalHomeRuntime: runtime });
    const runner: import('../systemTaskCliRunner').CliSystemTasksRunnerAdapter = {
      start: async (params) => await liveRunner.start(params) as Awaited<ReturnType<typeof runner.start>>,
      poll: async (params) => await liveRunner.poll(params) as Awaited<ReturnType<typeof runner.poll>>,
      respond: liveRunner.respond,
      cancel: liveRunner.cancel,
    };
    const runtimeTask = (kind: 'relay.runtime.status.v1' | 'relay.runtime.start.v1') => runSystemTaskToCompletion({
      runner,
      spec: { kind, protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, params: { target: { kind: 'local' }, ...runtime } },
    });
    await expect(runtimeTask('relay.runtime.status.v1')).resolves.toMatchObject({
      ok: true, data: { warnings: expect.arrayContaining([expect.any(String)]) },
    });
    await expect(runtimeTask('relay.runtime.start.v1')).resolves.toMatchObject({
      ok: false, error: { code: 'restore_recovery_required' },
    });

    const output = captureConsoleLogAndMuteStdout();
    try {
      await expect(handleHomeCommand(['recover-restore', '--channel', 'stable', '--mode', 'user'], {
        createRunner: () => runner,
        resolvePath: (path) => resolve(path),
        isInteractiveTerminal: () => true,
        promptInput: async () => 'n',
        sleep: async (ms) => await new Promise((done) => setTimeout(done, ms)),
        resolveDefaultChannel: () => 'stable',
      })).rejects.toMatchObject({ code: 'confirmation_declined' });
    } finally {
      output.restore();
    }
    await expect(readFile(journalPath, 'utf8')).resolves.toBe(journal);
    await expect(readFile(layout.masterSecretPath)).resolves.toEqual(promotedBytes);

    await expect(runHome(['recover-restore', '--yes'])).resolves.toMatchObject({
      result: { ok: true, data: { outcome: 'rolled_back' } },
    });
    await expect(readFile(layout.masterSecretPath)).resolves.toEqual(previousBytes);
    await expect(stat(journalPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
}, 60_000);
