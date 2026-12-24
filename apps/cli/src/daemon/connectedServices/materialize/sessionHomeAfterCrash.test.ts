import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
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
const agentIds = ['opencode', 'claude', 'codex', 'pi', 'gemini', 'kilo', 'antigravity', 'grok', 'kimi', 'muse', 'droid', 'fx'] as const;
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
