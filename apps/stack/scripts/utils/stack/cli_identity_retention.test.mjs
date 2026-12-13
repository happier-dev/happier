// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { reclaimQaIdentityPayloads } from './cli_identity_retention.mjs';

test('QA retention honors an optional keep inventory, keeps live/recent identities and never removes history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-identity-retention-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal((await reclaimQaIdentityPayloads({ stackDir: join(root, 'main'), apply: true })).skipped, 'outside-qa-scope');
  const stackDir = join(root, 'agent-qa-retention');
  const old = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
  const homes = {};
  for (const id of ['retired', 'kept', 'desired', 'recent', 'live']) {
    const home = join(stackDir, 'cli-identities', id);
    homes[id] = home;
    await mkdir(join(home, 'tools', 'browser-chromium'), { recursive: true });
    await writeFile(join(home, 'tools', 'browser-chromium', 'payload'), 'browser');
    await mkdir(join(home, 'sessions'), { recursive: true });
    await writeFile(join(home, 'sessions', 'history'), 'must survive');
    await mkdir(join(home, 'cache'));
    await writeFile(join(home, 'cache', 'unknown-state'), 'no disposal contract');
    for (const path of ['tools/browser-chromium/payload', 'tools/browser-chromium', 'tools', 'sessions/history', 'sessions', 'cache/unknown-state', 'cache', '']) {
      await utimes(join(home, path), old, old);
    }
  }
  await utimes(join(homes.recent, 'sessions', 'history'), new Date(), new Date());
  // An older live server scope remains a pin even beside a newer stopped one.
  for (const [server, pid] of [['live', process.pid], ['stopped', 999999999]]) {
    const scope = join(homes.live, 'servers', server);
    await mkdir(scope, { recursive: true });
    await writeFile(join(scope, 'daemon.state.json'), JSON.stringify({ pid }));
    await utimes(join(scope, 'daemon.state.json'), old, old);
    await utimes(scope, old, old);
  }
  await utimes(join(homes.live, 'servers'), old, old);
  await utimes(homes.live, old, old);
  await writeFile(join(stackDir, 'stack.runtime.json'), JSON.stringify({ daemon: { desiredStateByIdentity: { desired: 'running' } } }));
  // Without a keep list, live, desired and recent identities still pin their tools.
  assert.deepEqual((await reclaimQaIdentityPayloads({ stackDir })).candidates.sort(),
    [join(homes.kept, 'tools'), join(homes.retired, 'tools')].sort());
  await writeFile(join(stackDir, 'KEEP_IDENTITIES'), '# one identity per line\nkept\n');
  const dry = await reclaimQaIdentityPayloads({ stackDir });
  assert.deepEqual(dry.candidates, [join(homes.retired, 'tools')]);
  const result = await reclaimQaIdentityPayloads({ stackDir, apply: true });
  assert.deepEqual(result.removed, dry.candidates);
  for (const [id, home] of Object.entries(homes)) {
    assert.equal((await lstat(join(home, 'sessions', 'history'))).isFile(), true);
    assert.equal((await lstat(join(home, 'cache', 'unknown-state'))).isFile(), true);
    if (id !== 'retired') assert.equal((await lstat(join(home, 'tools'))).isDirectory(), true);
  }
});
