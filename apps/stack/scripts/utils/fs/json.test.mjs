// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import * as owner from './json.mjs';

test('synchronous JSON publication leaves no truncated final record when interrupted', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-json-publication-' });
  const path = join(fixture.root, 'reader.json');
  owner.writeJsonAtomicSync(path, { pid: process.pid, generation: 'installed' });
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (target, ...args) => {
    write(target, '{');
    throw new Error('interrupted write');
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => owner.writeJsonAtomicSync(path, { pid: process.pid }), /interrupted write/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path, 'utf8')), { pid: process.pid, generation: 'installed' });
  assert.deepEqual(fs.readdirSync(fixture.root), ['reader.json']);
});
