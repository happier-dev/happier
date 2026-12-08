// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../stack/scripts/testkit/core/temp_fixture.mjs';
import { prepareUiSourcePluginInventory } from './ensureWorkspacePackagesBuilt.mjs';

test('source UI preparation reaps interrupted compiler stages while retaining live owners and recent scratch',
  { skip: process.platform !== 'linux' }, async t => {
    const fixture = await createTempFixture(t, { prefix: 'hstack-ui-interrupted-stage-' });
    // Keep actual filesystem/process custody without reading secret process environments.
    const readFileSync = fs.readFileSync;
    fs.readFileSync = (path, ...args) => /^\/proc\/\d+\/environ$/.test(String(path)) ? '' : readFileSync(path, ...args);
    syncBuiltinESMExports();
    t.after(() => { fs.readFileSync = readFileSync; syncBuiltinESMExports(); });
    const uiPackageDir = fixture.path('repo/apps/ui');
    const parent = fixture.path('consumer');
    const artifactStore = join(parent, 'artifacts');
    await mkdir(uiPackageDir, { recursive: true });
    await mkdir(join(artifactStore, 'plugin/retained'), { recursive: true });
    const readdirSync = fs.readdirSync;
    let graphStoreReads = 0;
    fs.readdirSync = (path, ...args) => {
      if (String(path) === artifactStore || String(path).startsWith(`${artifactStore}/`)) graphStoreReads++;
      return readdirSync(path, ...args);
    };
    syncBuiltinESMExports();
    t.after(() => { fs.readdirSync = readdirSync; syncBuiltinESMExports(); });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const names = ['.happier-plugin-ui-stage-orphan', '.happier-plugin-ui-stage-2147483647-orphan',
      `.happier-plugin-ui-stage-${process.pid}-live`, '.happier-plugin-ui-stage-recent', 'unrelated'];
    for (const name of names) {
      const directory = join(parent, name);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'input'), 'payload');
      if (!name.endsWith('recent')) {
        await utimes(join(directory, 'input'), old, old);
        await utimes(directory, old, old);
      }
    }
    const cancellation = new AbortController();
    const stop = new Error('stop before compiler');
    // Metro is a process boundary. Stop after the real preparation entry has
    // allocated scratch; no build or shared generated output is needed here.
    const metroServer = { getBundler: () => ({ getBundler: () => ({
      getDependencyGraph: async () => { cancellation.abort(stop); },
    }) }) };
    await assert.rejects(prepareUiSourcePluginInventory({ uiPackageDir, metroServer, signal: cancellation.signal,
      env: { ...process.env, HAPPIER_STACK_HOME_DIR: fixture.path('home'), HAPPIER_STACK_DISABLE_REFRESH_DEPS: '1',
        HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: join(parent, 'inventory.js') } }), error => error === stop);
    for (const name of names.slice(0, 2)) assert.equal(existsSync(join(parent, name)), false, name);
    for (const name of names.slice(2)) assert.equal(existsSync(join(parent, name)), true, name);
    assert.equal(graphStoreReads, 0, 'scratch preparation does not inventory already published plugin graphs');
  });
