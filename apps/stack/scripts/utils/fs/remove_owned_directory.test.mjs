import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { removeOwnedDirectory } from './remove_owned_directory.mjs';

function writeTree(root, { folders = 40, sealed = false } = {}) {
  for (let folder = 0; folder < folders; folder++) {
    const path = join(root, `folder-${folder}`);
    mkdirSync(path, { recursive: true });
    for (let file = 0; file < 100; file++) writeFileSync(join(path, `file-${file}`), '');
    if (sealed) chmodSync(path, 0o555);
  }
}

// The launcher of a Stack forwards every connection to its Server in the same thread.
test('the thread that deletes a tree goes on with its other work meanwhile', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-remove-' });
  for (const sealed of [false, true]) {
    if (sealed && process.platform === 'win32') continue;
    const tree = join(root, `tree-${sealed}`);
    writeTree(tree, { sealed });
    let turns = 0;
    const count = () => { turns++; turning = setImmediate(count); };
    let turning = setImmediate(count);
    await removeOwnedDirectory(tree);
    clearImmediate(turning);
    assert.equal(existsSync(tree), false);
    assert.ok(turns > 5, `${turns} turns while a ${sealed ? 'read-only' : 'writable'} tree went`);
  }
});

test('a deletion that fails keeps its code, and the next one still runs', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-remove-' });
  const missing = join(root, 'missing');
  await assert.rejects(removeOwnedDirectory(missing, { force: false }), { code: 'ENOENT' });
  await removeOwnedDirectory(missing);
  const [target, link] = [join(root, 'target'), join(root, 'link')];
  writeTree(target, { folders: 1 });
  symlinkSync(target, link, 'junction');
  await removeOwnedDirectory(link);
  assert.deepEqual([existsSync(link), existsSync(join(target, 'folder-0/file-0'))], [false, true], 'what a link names stays');
});

test('a process that has deleted a tree ends by itself', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-remove-' });
  writeTree(join(root, 'tree'), { folders: 1 });
  const code = `const { removeOwnedDirectory } = await import(${JSON.stringify(new URL('./remove_owned_directory.mjs', import.meta.url).href)});
    await removeOwnedDirectory(${JSON.stringify(join(root, 'tree'))}); console.log('removed');`;
  const { stdout, status } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20_000 });
  assert.deepEqual([stdout, status, existsSync(join(root, 'tree'))], ['removed\n', 0, false]);
});
