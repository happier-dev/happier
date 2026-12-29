// @happier-test-preparation source-condition
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import childProcess, { spawn } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { reapExpoPluginUiArtifacts } from './command.mjs';

test('startup retirement preserves a historical graph selected by an in-flight Plugin UI publication', {
  skip: process.platform !== 'linux',
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-expo-publication-retention-' });
  const projectDir = fileURLToPath(new URL('../../../../ui/', import.meta.url));
  const inventoryPath = fixture.path('inventory.js');
  const root = fixture.path('artifacts/machine-ssh', 'a'.repeat(64));
  const asset = join(root, 'ca.json.bundle');
  await mkdir(root, { recursive: true });
  await writeFile(asset, '{"status":"ready"}');
  const historical = new Date(Date.now() - 48 * 60 * 60 * 1000);
  for (const path of [asset, root]) await utimes(path, historical, historical);
  const inventory = 'export const BUNDLED_PLUGIN_UI_APP_ARTIFACTS = [];\n';
  await writeFile(inventoryPath, inventory);

  const { prepareUiSourcePluginInventory } = await import('../../../../ui/scripts/ensureWorkspacePackagesBuilt.mjs');
  const { resolveSourceUiAssetsRecordPath } = await import('../../../../ui/scripts/prepareSourceUiAssets.mjs');
  const candidate = `const BUNDLED_PLUGIN_UI_APP_ASSET_0 = () => require(${JSON.stringify(asset)});\n${inventory}`;
  // The compiler process has selected a historical, identical-byte graph. Its
  // output is real on disk and the producer's publication and reaper stay real.
  const compiler = `
    const fs = require('node:fs');
    const path = require('node:path');
    const [inventory, record, candidate] = process.argv.slice(1);
    fs.mkdirSync(path.dirname(inventory), { recursive: true });
    fs.writeFileSync(inventory, candidate);
    fs.writeFileSync(record, JSON.stringify({ version: 1, assetPaths: [], outputPaths: [], publications: [] }));
  `;
  const selected = Promise.withResolvers();
  const release = Promise.withResolvers();
  const rename = fs.promises.rename;
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === inventoryPath) { selected.resolve(); await release.promise; }
    return rename(from, to);
  });
  const originalReaddir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (path, ...args) => path === '/proc' ? [] : originalReaddir(path, ...args));
  const substituteCompiler = args => {
    const index = args.findIndex(arg => typeof arg === 'string' && basename(arg) === 'build_source_web_ui.mjs');
    if (index < 0) return null;
    const { inventoryPath: output } = JSON.parse(args[index + 1]);
    return ['-e', compiler, output, resolveSourceUiAssetsRecordPath(output), candidate];
  };
  const nativeSpawn = childProcess.spawn;
  const fork = childProcess.fork;
  t.mock.method(childProcess, 'spawn', (command, args, options) => {
    const replacement = substituteCompiler(args);
    return replacement ? nativeSpawn(process.execPath, replacement, options) : nativeSpawn(command, args, options);
  });
  t.mock.method(childProcess, 'fork', (modulePath, args, options) => {
    const replacement = basename(modulePath) === 'proc.mjs' && substituteCompiler(JSON.parse(args[1]).args);
    return replacement ? nativeSpawn(process.execPath, replacement, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
      : fork(modulePath, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const preparation = prepareUiSourcePluginInventory({ uiPackageDir: projectDir,
    env: { ...process.env, HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: inventoryPath } });
  try {
    await Promise.race([selected.promise, preparation]);
    const retirement = reapExpoPluginUiArtifacts({ projectDir, inventoryPath });
    // Let retirement run against the incumbent inventory before releasing the
    // rename, or release after the observation window if retirement is queued.
    try { await Promise.race([retirement, delay(250)]); } finally { release.resolve(); }
    assert.equal((await preparation).published, true);
    await retirement;
    assert.equal(await readFile(inventoryPath, 'utf8'), candidate);
    assert.equal(await readFile(asset, 'utf8'), '{"status":"ready"}');
  } finally {
    release.resolve();
    await preparation.catch(() => {});
  }
});

test('a live Metro releases superseded plugin graphs by reference and keeps only graphs in use', { skip: process.platform !== 'linux' }, async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-expo-artifact-retention-' });
  const parent = fixture.path('plugin-ui');
  const inventoryPath = join(parent, 'inventory.js');
  const statePath = fixture.path('expo.state.json');
  const preparation = join(parent, 'preparation-ABC123');
  const superseded = join(parent, 'artifacts/fixture', 'a'.repeat(64));
  const inUse = join(parent, 'artifacts/fixture', 'b'.repeat(64));
  for (const root of [preparation, superseded, inUse]) {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'old.chunk.bundle'), 'old unreferenced graph');
  }
  await writeFile(inventoryPath, 'export const BUNDLED_PLUGIN_UI_APP_ARTIFACTS = {};');
  const historical = new Date(Date.now() - 48 * 60 * 60 * 1000);
  for (const root of [preparation, superseded, inUse]) {
    await utimes(join(root, 'old.chunk.bundle'), historical, historical);
    await utimes(root, historical, historical);
  }
  // An open page still loads parts of the builds just before the current one.
  const recent = ['c', 'd', 'e'].map(name => join(parent, 'artifacts/fixture', name.repeat(64)));
  const lastNight = new Date(Date.now() - 13 * 60 * 60 * 1000);
  const older = join(parent, 'artifacts/fixture', 'f'.repeat(64));
  for (const [index, root] of [older, ...recent].entries()) {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'old.chunk.bundle'), 'old unreferenced graph');
    const time = new Date(lastNight.getTime() + index * 1000);
    await utimes(join(root, 'old.chunk.bundle'), time, time);
    await utimes(root, time, time);
  }
  // A real live process stands in for Metro: bound to the inventory like the
  // dev server, with its cwd inside one graph. Only the /proc listing is
  // narrowed to it (OS boundary); state, inventory and deletion stay real.
  const metro = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: inUse, stdio: 'ignore',
    env: { ...process.env, HAPPIER_UI_PLUGIN_ARTIFACT_INVENTORY: inventoryPath } });
  t.after(() => metro.kill('SIGKILL'));
  await writeFile(statePath, JSON.stringify({ pid: metro.pid }));
  const readdir = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (path, ...args) => path === '/proc' ? [String(metro.pid)] : readdir(path, ...args));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const options = { projectDir: fileURLToPath(new URL('../../../../ui/', import.meta.url)), inventoryPath, statePath };
  const dry = await reapExpoPluginUiArtifacts({ ...options, dryRun: true });
  assert.equal(dry.reclaimableRoots, 3, 'superseded graphs are nominated while Metro lives');
  await stat(superseded);
  const result = await reapExpoPluginUiArtifacts(options);
  assert.equal(result.reclaimedRoots, 3, 'a live Metro no longer pins every graph it ever served');
  await assert.rejects(stat(superseded), { code: 'ENOENT' });
  await assert.rejects(stat(preparation), { code: 'ENOENT' });
  await assert.rejects(stat(older), { code: 'ENOENT' }, 'half a day is enough for a build that three newer ones replaced');
  for (const root of recent) await stat(root);
  await stat(inUse); // a graph a live process uses is never deleted
  assert.equal(await readFile(inventoryPath, 'utf8'), 'export const BUNDLED_PLUGIN_UI_APP_ARTIFACTS = {};');
});


test('artifact retirement reads an unchanged inventory once per pass, independent of retired roots', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-expo-retention-cost-' });
  const { reapBundledPluginUiArtifactStore } = await import('../../../../ui/scripts/generateBundledPluginUiArtifacts.mjs');
  const inventoryPath = fixture.path('inventory.js');
  const artifactStoreDir = fixture.path('artifacts');
  const procRoot = fixture.path('empty-proc');
  await mkdir(procRoot);
  const historical = new Date(Date.now() - 48 * 60 * 60 * 1000);
  for (let index = 0; index < 64; index++) {
    const path = join(artifactStoreDir, 'fixture', index.toString(16).padStart(64, '0'));
    await mkdir(path, { recursive: true });
    await utimes(path, historical, historical);
  }
  await writeFile(inventoryPath, 'export const BUNDLED_PLUGIN_UI_APP_ARTIFACTS = {};');
  let inventoryReads = 0;
  const readFile = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === inventoryPath) inventoryReads++;
    return readFile(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    const result = await reapBundledPluginUiArtifactStore({ artifactStoreDir, inventoryPaths: [inventoryPath],
      procRoot, dryRun: true, retainCandidate: () => false });
    assert.equal(result.reclaimableRoots, 64);
    assert.equal(inventoryReads, 1, 'reference parsing scales with publications, not retired generations');
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});
