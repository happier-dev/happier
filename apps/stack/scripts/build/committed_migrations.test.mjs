// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { captureSourceWebBuildInputs } from './build_source_runtime.mjs';
import { publishCommittedMigrationSelection } from './committed_migrations.mjs';

test('server capture admits committed migration bytes and reports untracked and modified folders once', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-head-migrations-' });
  const repoDir = fixture.path('repo');
  await mkdir(join(repoDir, 'apps/server/sources'), { recursive: true });
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ private: true, workspaces: ['apps/*'] }));
  await writeFile(join(repoDir, 'apps/server/package.json'), JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
  await writeFile(join(repoDir, 'apps/server/sources/main.ts'), 'export {};');
  const root = 'apps/server/prisma/migrations';
  const committed = '20261208000000_committed';
  const modified = '20261208000001_modified';
  const untracked = '20261208144500_automation_session_lifecycle_u2_events';
  for (const name of [committed, modified]) {
    await mkdir(join(repoDir, root, name), { recursive: true });
    await writeFile(join(repoDir, root, name, 'migration.sql'), 'SELECT 1;\n');
  }
  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  await writeFile(join(repoDir, root, modified, 'migration.sql'), 'SELECT 2;\n');
  await mkdir(join(repoDir, root, untracked), { recursive: true });
  // Incident shape: enum values and a CHECK referencing them in one transaction.
  await writeFile(join(repoDir, root, untracked, 'migration.sql'),
    "ALTER TYPE lifecycle ADD VALUE 'u2';\nALTER TABLE events ADD CHECK (kind <> 'u2');\n");
  const lines = [];
  t.mock.method(console, 'error', line => lines.push(String(line)));
  const outputDir = fixture.path('capture');
  const capture = await captureSourceWebBuildInputs({ repoDir, outputDir, component: 'server',
    env: { ...process.env, HAPPIER_STACK_SOURCE_MIRROR: '0' } });
  assert.equal(await readFile(join(outputDir, root, committed, 'migration.sql'), 'utf8'), 'SELECT 1;\n');
  for (const name of [modified, untracked]) {
    await assert.rejects(access(join(outputDir, root, name)), { code: 'ENOENT' });
    assert.equal(capture.files.some(path => path.startsWith(`${root}/${name}/`)), false);
    assert.equal(lines.filter(line => line.includes('HSTACK_MIGRATION_UNCOMMITTED_EXCLUDED')
      && line.includes(name) && line.includes(name === modified ? 'modified' : 'untracked')).length, 1);
  }
  assert.equal(await readFile(join(repoDir, root, modified, 'migration.sql'), 'utf8'), 'SELECT 2;\n');
  await access(join(repoDir, root, untracked, 'migration.sql'));
  // The actual service host has a source mirror, without the controller's Git.
  await publishCommittedMigrationSelection({ repoDir, env: {} });
  const mirror = fixture.path('mirror');
  await cp(repoDir, mirror, { recursive: true, filter: source => !source.includes('/.git') });
  lines.length = 0;
  const mirroredCapture = fixture.path('mirrored-capture');
  await captureSourceWebBuildInputs({ repoDir: mirror, outputDir: mirroredCapture, component: 'server',
    env: { ...process.env, HAPPIER_STACK_SOURCE_MIRROR: '1' } });
  assert.equal(await readFile(join(mirroredCapture, root, committed, 'migration.sql'), 'utf8'), 'SELECT 1;\n');
  for (const name of [modified, untracked]) {
    await assert.rejects(access(join(mirroredCapture, root, name)), { code: 'ENOENT' });
    assert.equal(lines.filter(line => line.includes('HSTACK_MIGRATION_UNCOMMITTED_EXCLUDED') && line.includes(name)).length, 1);
  }
  // A later mirror edit cannot replace the bytes admitted by the controller.
  await writeFile(join(mirror, root, committed, 'migration.sql'), 'SELECT 99;\n');
  const changedCapture = fixture.path('changed-mirror');
  await captureSourceWebBuildInputs({ repoDir: mirror, outputDir: changedCapture, component: 'server',
    env: { ...process.env, HAPPIER_STACK_SOURCE_MIRROR: '1' } });
  await assert.rejects(access(join(changedCapture, root, committed)), { code: 'ENOENT' });
  git('add', `${root}/${untracked}`);
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'final migration');
  await publishCommittedMigrationSelection({ repoDir, env: {} });
  await cp(join(repoDir, 'apps/server/committed-migrations.capture.json'), join(mirror, 'apps/server/committed-migrations.capture.json'));
  await writeFile(join(mirror, root, committed, 'migration.sql'), 'SELECT 1;\n');
  const finalized = await captureSourceWebBuildInputs({ repoDir: mirror, outputDir: fixture.path('finalized'), component: 'server',
    env: { ...process.env, HAPPIER_STACK_SOURCE_MIRROR: '1' } });
  await access(join(finalized.repoDir, root, untracked, 'migration.sql'));
  assert.notEqual(finalized.inputIdentity, capture.inputIdentity, 'committing unchanged SQL invalidates a capture that previously excluded it');
});
