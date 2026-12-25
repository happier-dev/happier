import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';

import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { CatalogAgentId } from '@/agent/catalog/ids';
import { buildConnectedServiceCredentialRecord } from '@happier-dev/protocol';
import { materializeConnectedServicesForSpawn } from './materializeConnectedServicesForSpawn';

/** Everything an Agent wrote into its Session's own home is there at the next start, however the last one ended. */
const agentIds = ['opencode', 'claude', 'codex', 'pi', 'gemini', 'kilo', 'antigravity', 'grok', 'kimi', 'muse', 'droid', 'fx', 'devin'] as const;
let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

beforeAll(async () => {
  fixture = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: agentIds.map(id => `happier.agent.${id}`),
      scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() } },
  });
  await fixture.registry.activateContributionsOnDemand(agentIds.map(id =>
    ({ pluginId: `happier.agent.${id}`, family: 'agents', localId: id })));
});
afterAll(async () => { await fixture.dispose(); });

async function guestSession(agentId: CatalogAgentId) {
  const root = await mkdtemp(join(tmpdir(), 'session-home-crash-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return async () => {
    const started = await materializeConnectedServicesForSpawn({
      agentId, materializationKey: 'guest-session', retainedForSession: true, nativeHomeOnly: true,
      activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'),
      recordsByServiceId: new Map(), allowNativeAccountState: false, processEnv: {},
    });
    if (!started?.targetMaterializedRoot) throw new Error('The Session has no home');
    return started.targetMaterializedRoot;
  };
}

it('keeps the conversation OpenCode had only in its write-ahead log when it was killed', async () => {
  const start = await guestSession('opencode');
  const database = join(await start(), 'opencode/opencode.db');
  await mkdir(join(database, '..'), { recursive: true });
  const agent = spawn(process.execPath, ['-e', `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE message (text TEXT); INSERT INTO message VALUES ('before'); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO message VALUES ('anchor')");
    process.stdout.write('written'); setInterval(() => {}, 1000);
  `, database], { stdio: ['ignore', 'pipe', 'inherit'] });
  onTestFinished(() => { agent.kill('SIGKILL'); });
  await once(agent.stdout, 'data');
  agent.kill('SIGKILL');
  await once(agent, 'exit');
  expect((await stat(`${database}-wal`)).size).toBeGreaterThan(0);

  const next = new DatabaseSync(join(await start(), 'opencode/opencode.db'));
  onTestFinished(() => next.close());
  expect(next.prepare('SELECT text FROM message').all().map(row => row.text)).toEqual(['before', 'anchor']);
});

it('keeps what the owner\'s own Session wrote when it runs on a picked account', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-home-picked-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const start = async (accessToken: string) => {
    const started = await materializeConnectedServicesForSpawn({
      agentId: 'opencode', materializationKey: 'owner-session', retainedForSession: true,
      activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'), processEnv: { HOME: root },
      connectedAccountMaterializationAuthority: { kind: 'legacy_unfenced_one_shot' },
      recordsByServiceId: new Map([['openai-codex', buildConnectedServiceCredentialRecord({ now: 1, serviceId: 'openai-codex',
        profileId: 'work', kind: 'oauth', expiresAt: 123, oauth: { accessToken, refreshToken: 'refresh', idToken: 'id',
          scope: 'openid profile', tokenType: 'Bearer', providerAccountId: 'work', providerEmail: null } })]]),
    });
    if (!started?.targetMaterializedRoot) throw new Error('The Session has no home');
    return started.targetMaterializedRoot;
  };
  const home = await start('first');
  await writeFile(join(home, 'newest'), 'anchor');
  const { ino } = await stat(join(home, 'newest'));
  expect(await start('second')).toBe(home);
  expect((await stat(join(home, 'newest'))).ino).toBe(ino);
});

/** One computer; each call starts an own OpenCode Session on a picked account, whose store is shared by default. */
async function openCodeComputer() {
  const root = await mkdtemp(join(tmpdir(), 'session-home-opencode-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const ownDatabase = join(root, '.local/share/opencode/opencode.db');
  const start = async (session: string) => {
    const started = await materializeConnectedServicesForSpawn({
      agentId: 'opencode', materializationKey: session, retainedForSession: true,
      activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'), processEnv: { HOME: root },
      connectedAccountMaterializationAuthority: { kind: 'legacy_unfenced_one_shot' },
      recordsByServiceId: new Map([['openai-codex', buildConnectedServiceCredentialRecord({ now: 1, serviceId: 'openai-codex',
        profileId: 'work', kind: 'oauth', expiresAt: 123, oauth: { accessToken: 'access', refreshToken: 'refresh', idToken: 'id',
          scope: 'openid profile', tokenType: 'Bearer', providerAccountId: 'work', providerEmail: null } })]]),
    });
    if (!started?.targetMaterializedRoot) throw new Error('The Session has no home');
    return join(started.targetMaterializedRoot, 'opencode/opencode.db');
  };
  /** An Agent still running when its daemon goes: the newest message is only in the write-ahead log. */
  const converse = async (database: string, text: string) => {
    await mkdir(join(database, '..'), { recursive: true });
    const db = new DatabaseSync(database);
    onTestFinished(() => { if (db.isOpen) db.close(); });
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE IF NOT EXISTS message (text TEXT)');
    db.prepare('INSERT INTO message VALUES (?)').run(text);
  };
  const read = (database: string) => {
    const db = new DatabaseSync(database);
    try { return db.prepare('SELECT text FROM message').all().map(row => row.text); } finally { db.close(); }
  };
  return { ownDatabase, start, converse, read };
}

it('finds each OpenCode conversation again when the computer\'s own database appears after the first Sessions', async () => {
  const { ownDatabase, start, converse, read } = await openCodeComputer();
  const [one, two] = await Promise.all([start('one'), start('two')]);
  await converse(one, 'from one');
  await converse(two, 'from two');
  // OpenCode imports its older conversations only while this file is missing, so Happier never creates it.
  await expect(stat(ownDatabase)).rejects.toMatchObject({ code: 'ENOENT' });
  await converse(ownDatabase, 'own');

  expect(read(await start('one'))).toEqual(['from one']);
  expect(read(await start('two'))).toEqual(['from two']);
  // A Session that starts now shares the computer's database, and still does at its next start.
  await converse(await start('three'), 'from three');
  expect(read(await start('three'))).toEqual(['own', 'from three']);
  expect(read(ownDatabase)).toEqual(['own', 'from three']);
});

it('keeps Devin\'s private conversations when the computer\'s own Devin has a database too', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-home-devin-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const nativeData = join(root, 'data');
  const start = async (stateMode: 'shared' | 'isolated') => (await materializeConnectedServicesForSpawn({
    agentId: 'devin', materializationKey: 'session', retainedForSession: true, nativeHomeOnly: true,
    activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'), recordsByServiceId: new Map(),
    connectedAccountMaterializationAuthority: { kind: 'legacy_unfenced_one_shot' },
    processEnv: { HOME: root, XDG_DATA_HOME: nativeData, APPDATA: nativeData },
    accountSettings: { connectedServicesProviderStateSharingSettingsV1: {
      v: 1, defaults: { configMode: 'isolated', stateMode }, byAgentId: {}, acknowledgedRisksByAgentId: {},
    } },
  }))!.targetMaterializedRoot!;
  const write = async (database: string, text: string, close: boolean) => {
    await mkdir(join(database, '..'), { recursive: true });
    const db = new DatabaseSync(database);
    onTestFinished(() => { if (db.isOpen) db.close(); });
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE IF NOT EXISTS message (text TEXT)');
    db.prepare('INSERT INTO message VALUES (?)').run(text);
    if (close) db.close();
  };
  const read = (database: string) => {
    const db = new DatabaseSync(database);
    try { return db.prepare('SELECT text FROM message').all().map(row => row.text); } finally { db.close(); }
  };
  const own = join(nativeData, 'devin/cli/sessions.db');
  await write(own, 'own', true);
  await write(join(await start('isolated'), 'devin/cli/sessions.db'), 'anchor', false);

  expect(read(join(await start('shared'), 'devin/cli/sessions.db'))).toEqual(['anchor']);
  // Nothing of the private database lands beside the computer's own.
  expect((await readdir(join(nativeData, 'devin/cli'))).filter(name => !/^sessions\.db(-wal|-shm)?$/.test(name))).toEqual([]);
  expect(read(own)).toEqual(['own']);
});

it.each((['claude', 'codex', 'gemini', 'antigravity', 'grok', 'kimi', 'droid', 'fx', 'devin'] as const).flatMap(agentId => (['shared', 'isolated'] as const).map(before => ({ agentId, before }))))(
  'finds what $agentId wrote on a fresh computer again when its state was $before before', async ({ agentId, before }) => {
    const entry = await fixture.registry.acquireAgentCatalogEntry!(agentId);
    const { state } = (await entry!.getConnectedServiceStateSharingDescriptor!())!;
    const root = await mkdtemp(join(tmpdir(), 'session-home-shared-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const start = async (stateMode: 'shared' | 'isolated') => (await materializeConnectedServicesForSpawn({
      agentId, materializationKey: 'session', retainedForSession: true, nativeHomeOnly: true,
      activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'), recordsByServiceId: new Map(),
      connectedAccountMaterializationAuthority: { kind: 'legacy_unfenced_one_shot' }, processEnv: { HOME: root },
      accountSettings: { connectedServicesProviderStateSharingSettingsV1: {
        v: 1, defaults: { configMode: 'isolated', stateMode }, byAgentId: {}, acknowledgedRisksByAgentId: {},
      } },
    }))!.targetMaterializedRoot!;
    const home = await start(before);
    const places = state.entries.filter(place => place.createIfMissing === 'directory').map(place => join(home, place.path));
    for (const place of places) {
      await mkdir(join(place, 'project'), { recursive: true });
      await writeFile(join(place, 'project/anchor.jsonl'), 'anchor');
    }
    expect(places).not.toEqual([]);
    expect(await start('shared')).toBe(home);
    for (const place of places) expect(await readFile(join(place, 'project/anchor.jsonl'), 'utf8')).toBe('anchor');
  });

it.each(agentIds)('starts %s again in the home it left, with files Happier doesn\'t know', async agentId => {
  const start = await guestSession(agentId);
  const home = await start();
  await mkdir(join(home, 'own'), { recursive: true });
  await writeFile(join(home, 'own/newest'), 'anchor');
  const { ino } = await stat(join(home, 'own/newest'));

  const again = await start();
  expect(again).toBe(home);
  expect(await readFile(join(again, 'own/newest'), 'utf8')).toBe('anchor');
  // The same file: an Agent that still has it open writes into this home, not into a deleted one.
  expect((await stat(join(again, 'own/newest'))).ino).toBe(ino);
});

it.each(['refused or cancelled at every step', 'cancelled after it was prepared', 'failed to launch'] as const)(
  'leaves the home as it was when a start into it %s', async how => {
    const root = await mkdtemp(join(tmpdir(), 'session-home-failed-start-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const start = async (overrides: Partial<Parameters<typeof materializeConnectedServicesForSpawn>[0]> = {}) =>
      await materializeConnectedServicesForSpawn({
        agentId: 'opencode', materializationKey: 'guest-session', nativeHomeOnly: true,
        activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'),
        recordsByServiceId: new Map(), allowNativeAccountState: false, processEnv: {}, ...overrides,
      });
    const home = (await start())!.targetMaterializedRoot!;
    await writeFile(join(home, 'newest'), 'anchor');
    const { ino } = await stat(join(home, 'newest'));
    const expectUntouched = async () => { expect((await stat(join(home, 'newest'))).ino).toBe(ino); };

    if (how === 'failed to launch') {
      await (await start())!.cleanupOnFailure!();
      await expectUntouched();
      return;
    }
    const cleanups: Array<() => Promise<void>> = [];
    const retainCleanup = async (cleanup: () => Promise<void>) => { cleanups.push(cleanup); return () => {}; };
    const cancel = async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); };
    if (how === 'cancelled after it was prepared') {
      await start({ retainCleanup });
      await cancel();
      await expectUntouched();
      return;
    }
    // The Account check brackets every write, so refusing at each check in turn fails the start before and after each.
    for (let refusedAt = 1, refused = true; refused; refusedAt += 1) {
      let checks = 0;
      refused = await start({ retainCleanup, isAccountRuntimeCurrent: async () => (checks += 1) !== refusedAt })
        .then(() => false, () => true);
      if (refused) await cancel();
      await expectUntouched();
      if (!refused) expect(refusedAt).toBeGreaterThan(2);
    }
  });
