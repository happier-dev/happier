// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';

import { looksLikeExpoMetro, observeExpoMetro, waitForExpoMetroRunning } from './expo.mjs';
import { SOURCE_UI_STATUS_PATH, writeSourceUiStatus } from './source_ui_status.cjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { watchUiSourcePluginInventory } from '../../../../ui/scripts/ensureWorkspacePackagesBuilt.mjs';

test('Metro status permits a loaded response beyond the private 800ms probe cutoff', async () => {
  const server = createServer((_req, res) => {
    setTimeout(() => res.end('packager-status:running'), 950);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal(await looksLikeExpoMetro({ port: server.address().port }), true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('waitForExpoMetroRunning waits until Metro reports running', async () => {
  let probes = 0;
  const result = await waitForExpoMetroRunning({
    port: 8081,
  }, {
    looksLikeExpoMetroImpl: async () => {
      probes += 1;
      return probes >= 3;
    },
    delayImpl: async () => {},
    nowMsImpl: (() => {
      let now = 0;
      return () => {
        now += 10;
        return now;
      };
    })(),
  });

  assert.equal(result.ok, true);
  assert.equal(result.probes, 3);
});

test('waitForExpoMetroRunning returns a non-ok result when the timeout elapses', async () => {
  const result = await waitForExpoMetroRunning({
    port: 8081,
    timeoutMs: 25,
    intervalMs: 10,
    continueOnTimeout: false,
  }, {
    looksLikeExpoMetroImpl: async () => false,
    delayImpl: async () => {},
    nowMsImpl: (() => {
      let now = 0;
      return () => {
        now += 10;
        return now;
      };
    })(),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'timeout');
  assert.equal(result.probes >= 2, true);
});

test('waitForExpoMetroRunning treats attended TUI deadlines as checkpoints until its caller cancels', async () => {
  let probes = 0;
  let checkpoints = 0;
  const result = await waitForExpoMetroRunning({
    port: 8081,
    timeoutMs: 25,
    intervalMs: 10,
    env: { HAPPIER_STACK_TUI: '1' },
    onTimeoutCheckpoint: () => { checkpoints += 1; },
  }, {
    looksLikeExpoMetroImpl: async () => {
      probes += 1;
      return probes >= 5;
    },
    delayImpl: async () => {},
    nowMsImpl: (() => {
      let now = 0;
      return () => { now += 10; return now; };
    })(),
  });

  assert.equal(result.ok, true);
  assert.equal(checkpoints >= 1, true);
});

test('waitForExpoMetroRunning owns its default polling delay', async () => {
  let probes = 0;
  const result = await waitForExpoMetroRunning({
    port: 8081,
    timeoutMs: 100,
    intervalMs: 1,
  }, {
    looksLikeExpoMetroImpl: async () => {
      probes += 1;
      return probes >= 2;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.probes, 2);
});

test('waitForExpoMetroRunning stops before probing when its caller cancels readiness', async () => {
  const controller = new AbortController();
  controller.abort(new Error('replacement lifecycle won'));
  let probes = 0;
  const result = await waitForExpoMetroRunning({
    port: 8081,
    timeoutMs: 100,
    intervalMs: 1,
    signal: controller.signal,
  }, {
    looksLikeExpoMetroImpl: async () => {
      probes += 1;
      return false;
    },
    delayImpl: async () => {},
    nowMsImpl: (() => {
      let now = 0;
      return () => {
        now += 10;
        return now;
      };
    })(),
  });

  assert.deepEqual(result, { ok: false, reason: 'aborted', probes: 0 });
  assert.equal(probes, 0);
});

async function serve(t, handler, host = '127.0.0.1') {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, host, resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return server.address().port;
}

test('Metro readiness cancellation wins while an otherwise healthy response body is pending', async t => {
  const controller = new AbortController();
  const port = await serve(t, (_request, response) => {
    response.writeHead(200, { 'x-react-native-project-root': '/fixture/project' });
    response.write('packager-status:');
    controller.abort(new Error('target closed'));
  });
  assert.deepEqual(await waitForExpoMetroRunning({ port, signal: controller.signal }),
    { ok: false, reason: 'aborted', probes: 1 });
});

test('looksLikeExpoMetro falls back to the root document when /status is unavailable', async t => {
  const port = await serve(t, (request, response) => {
    if (request.url === '/status') { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><html><div id="root"></div></html>');
  });
  assert.equal(await looksLikeExpoMetro({ port, timeoutMs: 1000 }), true);
});

test('a responsive Expo refuses readiness until its Plugin UI inventory is indexable', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-expo-source-ui-readiness-' });
  const uiPackageDir = fixture.path('apps/ui');
  const inventoryPath = fixture.path('inventory.js');
  const asset = fixture.path('ca.json.bundle');
  const candidatePath = fixture.path('inventory.next');
  await mkdir(fixture.path('apps/cli'), { recursive: true });
  await writeFile(fixture.path('apps/cli/package.json'), JSON.stringify({ bundledDependencies: [] }));
  const publish = async () => {
    await writeFile(candidatePath,
      `const BUNDLED_PLUGIN_UI_APP_ASSET_0 = () => require(${JSON.stringify(asset)});\n`
      + 'export const BUNDLED_PLUGIN_UI_APP_ARTIFACTS = [];\n');
    await rename(candidatePath, inventoryPath);
  };
  await writeFile(asset, '{}');
  await publish();
  const watcher = new EventEmitter();
  const bundler = { getWatcher: () => watcher, getDependencyGraph: async () => ({ doesFileExist: () => true }) };
  const owner = watchUiSourcePluginInventory({ uiPackageDir,
    env: { ...process.env, HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: inventoryPath },
    metroServer: { getWatchFolders: () => [], getBundler: () => ({ getBundler: () => bundler }) },
    metroConfig: { projectRoot: fixture.root, resolver: { sourceExts: ['js'], assetExts: ['bundle'] },
      watcher: { additionalExts: [] } },
  });
  t.after(() => owner.close());
  const port = await serve(t, (request, response) => {
    if (request.url === SOURCE_UI_STATUS_PATH) return void writeSourceUiStatus(response, owner.ready);
    response.end('packager-status:running');
  });
  assert.equal((await observeExpoMetro({ port })).status, 'ready');
  await unlink(asset);
  await publish();
  assert.deepEqual(await observeExpoMetro({ port }),
    { status: 'unavailable', reason: 'plugin_ui_inventory_unindexable' });
  await writeFile(asset, '{}');
  assert.equal((await observeExpoMetro({ port })).status, 'ready');
});

test('looksLikeExpoMetro falls back to IPv6 localhost', async t => {
  const port = await serve(t, (_request, response) => response.end('packager-status:running'), '::1');
  assert.equal(await looksLikeExpoMetro({ port, timeoutMs: 1000 }), true);
});

test('looksLikeExpoMetro accepts the Expo project-root header even if the body stalls', async t => {
  const port = await serve(t, (_request, response) => {
    response.writeHead(200, { 'x-react-native-project-root': '/fixture/project' });
    response.write('packager-status:');
  });
  assert.equal(await looksLikeExpoMetro({ port, timeoutMs: 50 }), true);
});
