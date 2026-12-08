// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';

import { writeArtifactManifest } from '../runtime/shared/artifact_manifest.mjs';
import { writeRuntimeManifest, writeRuntimePointer } from '../runtime/shared/runtime_manifest.mjs';
import {
  assertRuntimeProducerCanBeRemoved,
  pruneComponentArtifacts,
  pruneRuntimeSnapshots,
  resolveRuntimeRetentionPolicy,
} from './runtime_retention.mjs';

test('artifact retention leaves private in-progress publication directories to their output owner', async t => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'runtime-private-output-'));
  t.after(() => rm(stackBaseDir, { recursive: true, force: true }));
  const staging = join(stackBaseDir, 'artifacts', 'server', '.tmp.1.123.private');
  await mkdir(staging, { recursive: true });
  await writeFile(join(staging, 'unfinished'), 'private compiler output');
  await writeArtifact(stackBaseDir, 'server', 'complete', '2026-10-08T00:00:00Z');
  await pruneComponentArtifacts({ stackBaseDir, component: 'server', keepCount: 1 });
  assert.equal(await readFile(join(staging, 'unfinished'), 'utf8'), 'private compiler output');
});

async function writeRuntimeSnapshot(stackBaseDir, snapshotId, createdAt, target) {
  const snapshotDir = join(stackBaseDir, 'runtime', 'builds', snapshotId);
  await mkdir(join(snapshotDir, 'ui'), { recursive: true });
  await mkdir(join(snapshotDir, 'server'), { recursive: true });
  await mkdir(join(snapshotDir, 'cli'), { recursive: true });
  await writeFile(join(snapshotDir, 'ui', 'index.html'), `<html>${snapshotId}</html>`);
  await writeFile(join(snapshotDir, 'server', 'happier-server'), `server ${snapshotId}\n`);
  await writeFile(join(snapshotDir, 'cli', 'happier'), `daemon ${snapshotId}\n`);
  if (target) {
    await mkdir(join(snapshotDir, 'cli/package-dist'), { recursive: true });
    await writeFile(join(snapshotDir, 'cli/package-dist/index.mjs'), 'daemon node runtime');
    await writeFile(join(snapshotDir, 'cli/package-dist/.build-manifest.json'), JSON.stringify({ fingerprint: '0123456789abcdef' }));
  }
  await writeRuntimeManifest({
    manifestPath: join(snapshotDir, 'manifest.json'),
    manifest: {
      version: 1,
      snapshotId,
      sourceFingerprint: `source-${snapshotId}`,
      createdAt,
      ...(target ? { target } : {}),
      components: {
        web: { artifactFingerprint: `web-${snapshotId}`, entrypoint: 'ui/index.html' },
        server: { artifactFingerprint: `server-${snapshotId}`, entrypoint: 'server/happier-server' },
        daemon: { artifactFingerprint: `daemon-${snapshotId}`, entrypoint: 'cli/happier' },
      },
    },
  });
  return snapshotDir;
}

test('snapshot retention keeps the newest publication for each consumer target', async (t) => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'runtime-retention-targets-'));
  t.after(() => rm(stackBaseDir, { recursive: true, force: true }));
  const arm = { platform: 'linux', arch: 'arm64' };
  const x64 = { platform: 'linux', arch: 'x64' };
  await writeRuntimeSnapshot(stackBaseDir, 'x64', '2026-10-05T00:00:00Z', x64);
  await writeRuntimeSnapshot(stackBaseDir, 'arm-old', '2026-10-05T01:00:00Z', arm);
  await writeRuntimeSnapshot(stackBaseDir, 'arm-new', '2026-10-05T02:00:00Z', arm);
  const damaged = await writeRuntimeSnapshot(stackBaseDir, 'x64-damaged', '2026-10-05T03:00:00Z', x64);
  await rm(join(damaged, 'server'), { recursive: true });
  const result = await pruneRuntimeSnapshots({ stackBaseDir, keepCount: 1 });
  assert.deepEqual(result.keptSnapshotIds.sort(), ['arm-new', 'x64']);
});

test('component retention batches eligible artifacts into two censuses and retains late references', async t => {
  for (const count of [3, 1024]) {
    await t.test(`${count} eligible artifacts`, async t => {
      const { root: stackBaseDir } = await createTempFixture(t, { prefix: 'hstack-retention-batch-' });
      const procRoot = join(stackBaseDir, 'proc');
      await mkdir(join(procRoot, '42', 'fd'), { recursive: true });
      await writeFile(join(procRoot, '42', 'status'), `State:\tS\nUid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
      await writeFile(join(procRoot, '42', 'environ'), '');
      await writeFile(join(procRoot, '42', 'cmdline'), '');
      await writeFile(join(procRoot, '42', 'maps'), '');
      fs.symlinkSync(stackBaseDir, join(procRoot, '42', 'cwd'));
      const eligibleIds = [];
      for (let index = 0; index < count; index++) {
        const id = `obsolete-${index}`;
        eligibleIds.push(id);
        await writeArtifact(stackBaseDir, 'server', id, '2026-10-01T00:00:00Z');
      }
      // Invalid publications participate in the same sweep as expired valid ones.
      const invalid = join(stackBaseDir, 'artifacts', 'server', 'invalid');
      await mkdir(invalid);
      await writeArtifact(stackBaseDir, 'server', 'latest', '2026-10-03T00:00:00Z');
      const old = new Date(Date.now() - 3600000);
      const componentDir = join(stackBaseDir, 'artifacts', 'server');
      for (const id of [...eligibleIds, 'invalid']) {
        const directory = join(componentDir, id);
        if (id !== 'invalid') {
          fs.utimesSync(join(directory, 'payload', 'happier-server'), old, old);
          fs.utimesSync(join(directory, 'payload'), old, old);
          fs.utimesSync(join(directory, 'manifest.json'), old, old);
        }
        fs.utimesSync(directory, old, old);
      }
      const readdir = fs.readdirSync;
      let censuses = 0;
      // Count real OS observations; the production collector and deleter run unchanged.
      t.mock.method(fs, 'readdirSync', (path, ...args) => {
        if (path === procRoot && ++censuses === 2) {
          fs.symlinkSync(join(componentDir, eligibleIds[0], 'payload', 'happier-server'), join(procRoot, '42', 'fd', '9'));
        }
        return readdir(path, ...args);
      });
      t.mock.method(console, 'error', () => {});
      syncBuiltinESMExports();
      t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
      const result = await pruneComponentArtifacts({ stackBaseDir, component: 'server', keepCount: 1, unusedArtifactProcRoot: procRoot });
      assert.equal(censuses, 2, 'all eligible artifacts of a component share two process censuses');
      assert.deepEqual(result.keptFingerprints.sort(), [eligibleIds[0], 'latest'].sort());
      assert.deepEqual(result.removedEntries.sort(), [...eligibleIds.slice(1), 'invalid'].sort());
      assert.deepEqual(fs.readdirSync(componentDir).sort(), [eligibleIds[0], 'latest'].sort());
    });
  }
});

test('worker artifact retention uses the canonical count but preserves live descriptors and unknown observations', async t => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'hstack-worker-artifact-retention-'));
  t.after(() => rm(stackBaseDir, { recursive: true, force: true }));
  const procRoot = join(stackBaseDir, 'proc');
  await mkdir(join(procRoot, '42', 'fd'), { recursive: true });
  await writeFile(join(procRoot, '42', 'status'), 'State:\tS (sleeping)\n');
  const { symlink, access } = await import('node:fs/promises');
  await symlink(stackBaseDir, join(procRoot, '42', 'cwd'));
  await writeFile(join(procRoot, '42', 'maps'), '');
  await writeFile(join(procRoot, '42', 'environ'), '');
  await writeFile(join(procRoot, '42', 'cmdline'), '');
  const held = await writeArtifact(stackBaseDir, 'server', 'held', '2026-10-01T00:00:00Z');
  const obsolete = await writeArtifact(stackBaseDir, 'server', 'obsolete', '2026-10-02T00:00:00Z');
  await writeArtifact(stackBaseDir, 'server', 'latest', '2026-10-03T00:00:00Z');
  await symlink(join(held, 'payload', 'happier-server'), join(procRoot, '42', 'fd', '9'));
  const options = { stackBaseDir, component: 'server', keepCount: 1, unusedArtifactProcRoot: procRoot };
  const result = await pruneComponentArtifacts(options);
  assert.deepEqual(result.keptFingerprints.sort(), ['held', 'latest']);
  await access(held);
  await assert.rejects(access(obsolete), { code: 'ENOENT' });
  await rm(join(procRoot, '42', 'fd', '9'));
  await rm(join(procRoot, '42', 'maps'));
  await pruneComponentArtifacts(options);
  await access(held);
  await writeFile(join(procRoot, '42', 'maps'), '');
  await pruneComponentArtifacts(options);
  await assert.rejects(access(held), { code: 'ENOENT' });
});

async function writeArtifact(stackBaseDir, component, fingerprint, createdAt, extraManifest = {}) {
  const artifactDir = join(stackBaseDir, 'artifacts', component, fingerprint);
  const payloadDir = join(artifactDir, 'payload');
  await mkdir(payloadDir, { recursive: true });
  const entrypoint =
    component === 'web'
      ? 'index.html'
      : component === 'server'
        ? 'happier-server'
        : 'happier';
  await writeFile(join(payloadDir, entrypoint), `${component}:${fingerprint}\n`);
  await writeArtifactManifest({
    artifactDir,
    manifest: {
      version: 1,
      component,
      artifactFingerprint: fingerprint,
      sourceFingerprint: `source-${fingerprint}`,
      createdAt,
      payloadDir: 'payload',
      entrypoint,
      ...extraManifest,
    },
  });
  return artifactDir;
}

test('resolveRuntimeRetentionPolicy defaults to keeping current plus previous runtime and artifacts', () => {
  assert.deepEqual(resolveRuntimeRetentionPolicy({ env: {} }), {
    runtimeSnapshotKeepCount: 2,
    artifactKeepCount: 2,
  });
});

test('artifact dry run predicts apply while preserving selected, external and retained snapshot references without writes', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-artifact-inventory-' });
  const storage = join(root, 'stacks'), stackBaseDir = join(storage, 'producer');
  const selected = await writeRuntimeSnapshot(stackBaseDir, 'selected', '2026-10-01T00:00:00Z');
  const external = await writeRuntimeSnapshot(stackBaseDir, 'external', '2026-10-02T00:00:00Z');
  await writeRuntimeSnapshot(stackBaseDir, 'retained', '2026-10-03T00:00:00Z');
  await writeRuntimePointer({ currentPath: join(stackBaseDir, 'runtime', 'current.json'),
    pointer: { version: 1, snapshotId: 'selected', snapshotPath: selected, sourceFingerprint: 'source-selected' } });
  await writeRuntimePointer({ currentPath: join(storage, 'consumer', 'runtime', 'current.json'),
    pointer: { version: 1, snapshotId: 'external', snapshotPath: external, sourceFingerprint: 'source-external', producerStackName: 'producer' } });
  for (const id of ['selected', 'external', 'retained']) await writeArtifact(stackBaseDir, 'server', `server-${id}`, '2026-10-01T00:00:00Z');
  const obsolete = await writeArtifact(stackBaseDir, 'server', 'obsolete', '2026-10-01T00:00:00Z');
  await writeArtifact(stackBaseDir, 'server', 'latest', '2026-10-04T00:00:00Z');
  const invalid = join(stackBaseDir, 'artifacts', 'server', 'invalid');
  await mkdir(invalid);
  const privateDir = join(stackBaseDir, 'artifacts', 'server', '.tmp.in-progress');
  await mkdir(privateDir);
  const options = { stackBaseDir, component: 'server', keepCount: 1, runtimeSnapshotKeepCount: 3, externalReferenceStorageRoot: storage };
  // The filesystem is the boundary: dry-run inventory must not acquire even
  // the retention lock or invoke a write/removal adapter.
  const writes = [];
  for (const name of ['mkdir', 'writeFile', 'rename', 'rm', 'unlink']) {
    t.mock.method(fs.promises, name, (...args) => { writes.push(name); throw new Error(`unexpected dry-run filesystem mutation: ${name}`); });
  }
  for (const name of ['mkdirSync', 'writeFileSync', 'renameSync', 'rmSync', 'unlinkSync']) {
    t.mock.method(fs, name, () => { writes.push(name); throw new Error(`unexpected dry-run filesystem mutation: ${name}`); });
  }
  syncBuiltinESMExports();
  let dry;
  try {
    dry = await pruneComponentArtifacts({ ...options, dryRun: true });
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(dry.removedEntries, []);
  const inventory = new Map(dry.entries.map(entry => [entry.fingerprint, entry]));
  for (const id of ['selected', 'external', 'retained']) {
    assert.equal(inventory.get(`server-${id}`).reason, 'retained_snapshot_reference');
    assert.equal(inventory.get(`server-${id}`).disposition, 'keep');
  }
  assert.equal(inventory.get('latest').reason, 'newest_artifact');
  assert.equal(inventory.get('invalid').reason, 'invalid_manifest');
  assert.equal(inventory.get('.tmp.in-progress').reason, 'publication_in_progress');
  assert.equal(inventory.get('obsolete').directory, obsolete);
  assert.equal(inventory.get('obsolete').component, 'server');
  const predicted = dry.entries.filter(entry => entry.disposition === 'candidate').map(entry => entry.fingerprint).sort();
  const applied = await pruneComponentArtifacts(options);
  assert.deepEqual(applied.removedEntries.sort(), predicted);
  assert.deepEqual(applied.keptFingerprints.sort(), dry.keptFingerprints.sort());
  await assert.rejects(readFile(join(obsolete, 'manifest.json')), { code: 'ENOENT' });
});

test('artifact references preserve invalid manifests selected locally, externally or by snapshot retention', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-artifact-invalid-reference-' });
  const storage = join(root, 'stacks');
  const stackBaseDir = join(storage, 'producer');
  for (const [index, id] of ['selected', 'external', 'retained'].entries()) {
    await writeRuntimeSnapshot(stackBaseDir, id, `2026-10-0${index + 1}T00:00:00Z`);
    const artifactDir = join(stackBaseDir, 'artifacts', 'server', `server-${id}`);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(join(artifactDir, 'payload'), id);
  }
  await writeRuntimePointer({
    currentPath: join(stackBaseDir, 'runtime', 'current.json'),
    pointer: { version: 1, snapshotId: 'selected', snapshotPath: join(stackBaseDir, 'runtime', 'builds', 'selected'), sourceFingerprint: 'source-selected', updatedAt: '2026-10-01T00:00:00Z' },
  });
  await writeRuntimePointer({
    currentPath: join(storage, 'consumer', 'runtime', 'current.json'),
    pointer: { version: 1, producerStackName: 'producer', snapshotId: 'external', snapshotPath: join(stackBaseDir, 'runtime', 'builds', 'external'), sourceFingerprint: 'source-external', updatedAt: '2026-10-02T00:00:00Z' },
  });
  const result = await pruneComponentArtifacts({ stackBaseDir, component: 'server', keepCount: 1, runtimeSnapshotKeepCount: 3, externalReferenceStorageRoot: storage });
  assert.deepEqual(result.removedEntries, []);
  for (const id of ['selected', 'external', 'retained']) {
    assert.equal(await readFile(join(stackBaseDir, 'artifacts', 'server', `server-${id}`, 'payload'), 'utf8'), id);
  }
});

test('pruneRuntimeSnapshots keeps the active snapshot plus the newest previous snapshot and removes invalid directories', async () => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'runtime-retention-runtime-'));

  try {
    const oldest = await writeRuntimeSnapshot(stackBaseDir, 'snapshot-1', '2026-03-07T10:00:00.000Z');
    const previous = await writeRuntimeSnapshot(stackBaseDir, 'snapshot-2', '2026-03-07T11:00:00.000Z');
    const current = await writeRuntimeSnapshot(stackBaseDir, 'snapshot-3', '2026-03-07T12:00:00.000Z');
    const invalid = join(stackBaseDir, 'runtime', 'builds', 'snapshot-broken');
    await mkdir(invalid, { recursive: true });
    await writeFile(join(invalid, 'README.txt'), 'broken\n');
    await writeRuntimePointer({
      currentPath: join(stackBaseDir, 'runtime', 'current.json'),
      pointer: {
        version: 1,
        snapshotId: 'snapshot-3',
        snapshotPath: current,
        sourceFingerprint: 'source-snapshot-3',
        updatedAt: '2026-03-07T12:00:00.000Z',
      },
    });

    const result = await pruneRuntimeSnapshots({ stackBaseDir, keepCount: 2, preserveSnapshotIds: ['snapshot-3'] });

    assert.deepEqual(result.keptSnapshotIds.sort(), ['snapshot-2', 'snapshot-3']);
    assert.deepEqual(result.removedEntries.sort(), ['snapshot-1', 'snapshot-broken']);
    await assert.rejects(() => readFile(join(oldest, 'manifest.json'), 'utf8'), /ENOENT/);
    assert.equal(await readFile(join(previous, 'manifest.json'), 'utf8').then(Boolean), true);
    assert.equal(await readFile(join(current, 'manifest.json'), 'utf8').then(Boolean), true);
  } finally {
    await rm(stackBaseDir, { recursive: true, force: true });
  }
});

test('pruneRuntimeSnapshots preserves the snapshot referenced by current.json by default', async () => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'runtime-retention-current-pointer-'));

  try {
    const active = await writeRuntimeSnapshot(stackBaseDir, 'snapshot-active', '2026-03-07T10:00:00.000Z');
    const newer = await writeRuntimeSnapshot(stackBaseDir, 'snapshot-newer', '2026-03-07T11:00:00.000Z');
    await writeRuntimePointer({
      currentPath: join(stackBaseDir, 'runtime', 'current.json'),
      pointer: {
        version: 1,
        snapshotId: 'snapshot-active',
        snapshotPath: active,
        sourceFingerprint: 'source-snapshot-active',
        updatedAt: '2026-03-07T11:30:00.000Z',
      },
    });

    const result = await pruneRuntimeSnapshots({ stackBaseDir, keepCount: 1 });

    assert.deepEqual(result.keptSnapshotIds.sort(), ['snapshot-active']);
    assert.deepEqual(result.removedEntries.sort(), ['snapshot-newer']);
    assert.equal(await readFile(join(active, 'manifest.json'), 'utf8').then(Boolean), true);
    await assert.rejects(() => readFile(join(newer, 'manifest.json'), 'utf8'), /ENOENT/);
  } finally {
    await rm(stackBaseDir, { recursive: true, force: true });
  }
});

test('pruneRuntimeSnapshots preserves transitive snapshot references declared by the active manifest', async () => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'runtime-retention-reused-snapshot-'));

  try {
    const reused = await writeRuntimeSnapshot(stackBaseDir, 'snapshot-reused', '2026-03-07T10:00:00.000Z');
    const active = await writeRuntimeSnapshot(stackBaseDir, 'snapshot-active', '2026-03-07T11:00:00.000Z');
    const activeManifestPath = join(active, 'manifest.json');
    const activeManifest = JSON.parse(await readFile(activeManifestPath, 'utf8'));
    activeManifest.reusedSnapshotIds = ['snapshot-reused'];
    await writeFile(activeManifestPath, JSON.stringify(activeManifest, null, 2) + '\n', 'utf8');
    await writeRuntimePointer({
      currentPath: join(stackBaseDir, 'runtime', 'current.json'),
      pointer: {
        version: 1,
        snapshotId: 'snapshot-active',
        snapshotPath: active,
        sourceFingerprint: 'source-snapshot-active',
        updatedAt: '2026-03-07T11:30:00.000Z',
      },
    });

    const result = await pruneRuntimeSnapshots({ stackBaseDir, keepCount: 1 });

    assert.deepEqual(result.keptSnapshotIds.sort(), ['snapshot-active', 'snapshot-reused']);
    assert.deepEqual(result.removedEntries, []);
    assert.equal(await readFile(join(active, 'manifest.json'), 'utf8').then(Boolean), true);
    assert.equal(await readFile(join(reused, 'manifest.json'), 'utf8').then(Boolean), true);
  } finally {
    await rm(stackBaseDir, { recursive: true, force: true });
  }
});

test('pruneRuntimeSnapshots preserves snapshots selected by another managed stack and their dependencies', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'runtime-retention-external-pointer-'));
  const producerStackName = 'repo-happier-producer';
  const producerStackBaseDir = join(storageRoot, producerStackName);
  const consumerStackBaseDir = join(storageRoot, 'qa-consumer');

  try {
    const dependency = await writeRuntimeSnapshot(producerStackBaseDir, 'snapshot-dependency', '2026-03-07T09:00:00.000Z');
    const selected = await writeRuntimeSnapshot(producerStackBaseDir, 'snapshot-selected', '2026-03-07T10:00:00.000Z');
    const newest = await writeRuntimeSnapshot(producerStackBaseDir, 'snapshot-newest', '2026-03-07T11:00:00.000Z');
    const selectedManifestPath = join(selected, 'manifest.json');
    const selectedManifest = JSON.parse(await readFile(selectedManifestPath, 'utf8'));
    selectedManifest.reusedSnapshotIds = ['snapshot-dependency'];
    await writeFile(selectedManifestPath, JSON.stringify(selectedManifest, null, 2) + '\n', 'utf8');
    await writeRuntimePointer({
      currentPath: join(consumerStackBaseDir, 'runtime', 'current.json'),
      pointer: {
        version: 1,
        producerStackName,
        snapshotId: 'snapshot-selected',
        snapshotPath: selected,
        sourceFingerprint: 'source-snapshot-selected',
        updatedAt: '2026-03-07T11:30:00.000Z',
      },
    });

    const result = await pruneRuntimeSnapshots({
      stackBaseDir: producerStackBaseDir,
      keepCount: 1,
      externalReferenceStorageRoot: storageRoot,
    });

    assert.deepEqual(result.keptSnapshotIds.sort(), ['snapshot-dependency', 'snapshot-selected']);
    assert.deepEqual(result.removedEntries, ['snapshot-newest']);
    assert.equal(await readFile(join(dependency, 'manifest.json'), 'utf8').then(Boolean), true);
    assert.equal(await readFile(join(selected, 'manifest.json'), 'utf8').then(Boolean), true);
    await assert.rejects(() => readFile(join(newest, 'manifest.json'), 'utf8'), /ENOENT/);
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});

test('runtime producer removal is rejected while managed consumers select its snapshots', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'runtime-retention-remove-guard-'));
  const producerStackName = 'repo-happier-producer';
  const producerStackBaseDir = join(storageRoot, producerStackName);
  const selected = await writeRuntimeSnapshot(producerStackBaseDir, 'snapshot-selected', '2026-03-07T10:00:00.000Z');

  try {
    for (const consumerStackName of ['qa-one', 'qa-two']) {
      await writeRuntimePointer({
        currentPath: join(storageRoot, consumerStackName, 'runtime', 'current.json'),
        pointer: {
          version: 1,
          producerStackName,
          snapshotId: 'snapshot-selected',
          snapshotPath: selected,
          sourceFingerprint: 'source-snapshot-selected',
          updatedAt: '2026-03-07T11:30:00.000Z',
        },
      });
    }

    await assert.rejects(
      assertRuntimeProducerCanBeRemoved({ producerStackBaseDir, stacksStorageRoot: storageRoot }),
      /qa-one, qa-two/i,
    );
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});

test('pruneComponentArtifacts keeps the newest artifacts for a component and removes invalid directories', async () => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'runtime-retention-artifacts-'));

  try {
    const oldest = await writeArtifact(stackBaseDir, 'web', 'web-1', '2026-03-07T10:00:00.000Z');
    const previous = await writeArtifact(stackBaseDir, 'web', 'web-2', '2026-03-07T11:00:00.000Z');
    const current = await writeArtifact(stackBaseDir, 'web', 'web-3', '2026-03-07T12:00:00.000Z');
    const invalid = join(stackBaseDir, 'artifacts', 'web', 'web-broken');
    await mkdir(invalid, { recursive: true });
    await writeFile(join(invalid, 'README.txt'), 'broken\n');

    const result = await pruneComponentArtifacts({ stackBaseDir, component: 'web', keepCount: 2 });

    assert.deepEqual(result.keptFingerprints.sort(), ['web-2', 'web-3']);
    assert.deepEqual(result.removedEntries.sort(), ['web-1', 'web-broken']);
    await assert.rejects(() => readFile(join(oldest, 'manifest.json'), 'utf8'), /ENOENT/);
    assert.equal(await readFile(join(previous, 'manifest.json'), 'utf8').then(Boolean), true);
    assert.equal(await readFile(join(current, 'manifest.json'), 'utf8').then(Boolean), true);
  } finally {
    await rm(stackBaseDir, { recursive: true, force: true });
  }
});

test('pruneComponentArtifacts preserves snapshot-selected component support references and later releases them', async () => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'runtime-retention-component-support-'));

  try {
    const selected = await writeRuntimeSnapshot(
      stackBaseDir,
      'snapshot-selected',
      '2026-03-07T10:00:00.000Z',
    );
    const selectedManifestPath = join(selected, 'manifest.json');
    const selectedManifest = JSON.parse(await readFile(selectedManifestPath, 'utf8'));
    selectedManifest.components.server.artifactFingerprint = 'server-selected';
    await writeFile(selectedManifestPath, JSON.stringify(selectedManifest, null, 2) + '\n', 'utf8');
    await writeRuntimePointer({
      currentPath: join(stackBaseDir, 'runtime', 'current.json'),
      pointer: {
        version: 1,
        snapshotId: 'snapshot-selected',
        snapshotPath: selected,
        sourceFingerprint: 'source-snapshot-selected',
      },
    });

    const selectedServer = await writeArtifact(
      stackBaseDir,
      'server',
      'server-selected',
      '2026-03-07T09:00:00.000Z',
      { serverSupportArtifactFingerprint: 'server-support-selected' },
    );
    const newestServer = await writeArtifact(
      stackBaseDir,
      'server',
      'server-newest',
      '2026-03-07T11:00:00.000Z',
    );
    const selectedSupport = await writeArtifact(
      stackBaseDir,
      'server-support',
      'server-support-selected',
      '2026-03-07T09:00:00.000Z',
    );
    const newestSupport = await writeArtifact(
      stackBaseDir,
      'server-support',
      'server-support-newest',
      '2026-03-07T11:00:00.000Z',
    );

    const selectedServerResult = await pruneComponentArtifacts({
      stackBaseDir,
      component: 'server',
      keepCount: 1,
    });
    const selectedSupportResult = await pruneComponentArtifacts({
      stackBaseDir,
      component: 'server-support',
      keepCount: 1,
    });
    assert.deepEqual(selectedServerResult.keptFingerprints.sort(), ['server-newest', 'server-selected']);
    assert.deepEqual(selectedSupportResult.keptFingerprints.sort(), ['server-support-newest', 'server-support-selected']);
    assert.equal(await readFile(join(selectedServer, 'manifest.json'), 'utf8').then(Boolean), true);
    assert.equal(await readFile(join(selectedSupport, 'manifest.json'), 'utf8').then(Boolean), true);

    await rm(selected, { recursive: true, force: true });
    await rm(join(stackBaseDir, 'runtime', 'current.json'), { force: true });

    const releasedServerResult = await pruneComponentArtifacts({
      stackBaseDir,
      component: 'server',
      keepCount: 1,
    });
    const releasedSupportResult = await pruneComponentArtifacts({
      stackBaseDir,
      component: 'server-support',
      keepCount: 1,
    });
    assert.deepEqual(releasedServerResult.keptFingerprints, ['server-newest']);
    assert.deepEqual(releasedSupportResult.keptFingerprints, ['server-support-newest']);
    await assert.rejects(() => readFile(join(selectedServer, 'manifest.json'), 'utf8'), /ENOENT/);
    await assert.rejects(() => readFile(join(selectedSupport, 'manifest.json'), 'utf8'), /ENOENT/);
    assert.equal(await readFile(join(newestServer, 'manifest.json'), 'utf8').then(Boolean), true);
    assert.equal(await readFile(join(newestSupport, 'manifest.json'), 'utf8').then(Boolean), true);
  } finally {
    await rm(stackBaseDir, { recursive: true, force: true });
  }
});

test('external consumer selection preserves transitive component support artifacts and releases them after deselection', async () => {
  const storageRoot = await mkdtemp(join(tmpdir(), 'runtime-retention-external-support-'));
  const producerStackName = 'repo-happier-producer';
  const producerStackBaseDir = join(storageRoot, producerStackName);
  const consumerStackBaseDir = join(storageRoot, 'qa-consumer');

  try {
    const selected = await writeRuntimeSnapshot(
      producerStackBaseDir,
      'snapshot-selected',
      '2026-03-07T10:00:00.000Z',
    );
    const selectedManifestPath = join(selected, 'manifest.json');
    const selectedManifest = JSON.parse(await readFile(selectedManifestPath, 'utf8'));
    selectedManifest.components.server.artifactFingerprint = 'server-selected';
    await writeFile(selectedManifestPath, JSON.stringify(selectedManifest, null, 2) + '\n', 'utf8');
    await writeRuntimePointer({
      currentPath: join(consumerStackBaseDir, 'runtime', 'current.json'),
      pointer: {
        version: 1,
        producerStackName,
        snapshotId: 'snapshot-selected',
        snapshotPath: selected,
        sourceFingerprint: 'source-snapshot-selected',
      },
    });

    const selectedServer = await writeArtifact(
      producerStackBaseDir,
      'server',
      'server-selected',
      '2026-03-07T09:00:00.000Z',
      { serverSupportArtifactFingerprint: 'server-support-selected' },
    );
    const selectedSupport = await writeArtifact(
      producerStackBaseDir,
      'server-support',
      'server-support-selected',
      '2026-03-07T09:00:00.000Z',
    );
    await writeArtifact(producerStackBaseDir, 'server', 'server-newest', '2026-03-07T11:00:00.000Z');
    await writeArtifact(producerStackBaseDir, 'server-support', 'server-support-newest', '2026-03-07T11:00:00.000Z');

    const selectedServerResult = await pruneComponentArtifacts({
      stackBaseDir: producerStackBaseDir,
      component: 'server',
      keepCount: 1,
      externalReferenceStorageRoot: storageRoot,
    });
    const selectedSupportResult = await pruneComponentArtifacts({
      stackBaseDir: producerStackBaseDir,
      component: 'server-support',
      keepCount: 1,
      externalReferenceStorageRoot: storageRoot,
    });
    assert.deepEqual(selectedServerResult.keptFingerprints.sort(), ['server-newest', 'server-selected']);
    assert.deepEqual(selectedSupportResult.keptFingerprints.sort(), ['server-support-newest', 'server-support-selected']);
    assert.equal(await readFile(join(selectedServer, 'manifest.json'), 'utf8').then(Boolean), true);
    assert.equal(await readFile(join(selectedSupport, 'manifest.json'), 'utf8').then(Boolean), true);

    await rm(join(consumerStackBaseDir, 'runtime', 'current.json'), { force: true });
    await rm(selected, { recursive: true, force: true });

    const releasedServerResult = await pruneComponentArtifacts({
      stackBaseDir: producerStackBaseDir,
      component: 'server',
      keepCount: 1,
      externalReferenceStorageRoot: storageRoot,
    });
    const releasedSupportResult = await pruneComponentArtifacts({
      stackBaseDir: producerStackBaseDir,
      component: 'server-support',
      keepCount: 1,
      externalReferenceStorageRoot: storageRoot,
    });
    assert.deepEqual(releasedServerResult.keptFingerprints, ['server-newest']);
    assert.deepEqual(releasedSupportResult.keptFingerprints, ['server-support-newest']);
    await assert.rejects(() => readFile(join(selectedServer, 'manifest.json'), 'utf8'), /ENOENT/);
    await assert.rejects(() => readFile(join(selectedSupport, 'manifest.json'), 'utf8'), /ENOENT/);
  } finally {
    await rm(storageRoot, { recursive: true, force: true });
  }
});
