// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test from 'node:test';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { formatSourceRuntimeSourceTimes } from '../shared/source_bundle_record.mjs';
import { resolveServerRuntimeLaunchSpec } from './resolveServerRuntimeLaunchSpec.mjs';

async function setupRevisions(t) {
  const { resolveSourceRevisionIdentity } = await import('../../build/source_revision.mjs');
  const fixture = await createTempFixture(t);
  const repoDir = fixture.path('repo');
  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim();
  await mkdir(repoDir);
  git('init', '--quiet');
  const path = 'source.txt';
  await writeFile(fixture.path('repo', path), 'first revision');
  await writeFile(fixture.path('repo', 'pnpm-workspace.yaml'), 'packages: []\n');
  git('add', path, 'pnpm-workspace.yaml');
  const commit = message => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-am', message);
  commit('first');
  const first = await resolveSourceRevisionIdentity({ repoDir });
  await writeFile(fixture.path('repo', path), 'next revision');
  commit('next');
  const next = await resolveSourceRevisionIdentity({ repoDir });
  return { fixture, repoDir, first, next };
}

test('the prepared revision survives selection and each spawned server reports only its own exact commit', async t => {
  const { activatePreparedSourceRuntimeSelection, buildSourceRuntimeBundle } = await import('../../build/build_source_runtime.mjs');
  const { beginPendingSourceStart } = await import('../shared/pending_source_start.mjs');
  const { spawnRuntimeServerAfterMigration } = await import('./runServerRuntimeMigration.mjs');
  const { fixture, repoDir, first, next } = await setupRevisions(t);
  const stackBaseDir = fixture.path('stacks', 'qa');
  const entrypoint = fixture.path('stacks/source-bundles/runtime-fixture/apps/server/src/index.mjs');
  const built = { identity: 'fixture', entrypoint, runtimeDir: dirname(dirname(entrypoint)), serverDir: dirname(dirname(entrypoint)),
    env: { FIXTURE_GENERATION_ENV: 'kept' }, runtimeDependencyClosure: { packageFiles: [] } };
  const time = '2026-12-21T11:50:00.000Z';
  const capture = identity => ({ inputIdentity: 'a'.repeat(64), capturedAt: time,
    revision: identity.revision, overlayDigest: identity.overlayDigest });
  await mkdir(dirname(entrypoint), { recursive: true });
  await writeFile(entrypoint, "console.log(JSON.stringify([process.env.HAPPIER_RELEASE_SOURCE_SHA, process.env.FIXTURE_GENERATION_ENV]));\n");
  await writeFile(fixture.path('stacks/source-bundles/runtime-fixture/source-bundle.json'),
    JSON.stringify({ ...built, sourceCapture: capture(first) }));
  await mkdir(fixture.path('stacks/qa/source-runtime'), { recursive: true });
  // A pre-upgrade selection contains just the entrypoint. Its own completion
  // can still attest its original, committed revision.
  await writeFile(fixture.path('stacks/qa/source-runtime/selected-server.json'), JSON.stringify({ entrypoint }));

  const spawnSelected = async () => {
    const sourceRuntimeLaunch = await buildSourceRuntimeBundle({ repoDir, stackBaseDir, component: 'server', reuseSelected: true });
    const spec = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch, migrationsEnabled: false });
    const env = { HAPPIER_RELEASE_SOURCE_SHA: 'f'.repeat(40), ...spec.env };
    let output;
    const child = await spawnRuntimeServerAfterMigration({ serverLaunchSpec: spec, env,
      onServerLine: ({ stream, line }) => { if (stream === 'stdout') output = JSON.parse(line); } });
    assert.equal((await child.completion).code, 0);
    return output;
  };
  assert.deepEqual(await spawnSelected(), [first.revision, 'kept']);

  // The next commit may adopt identical consumed bytes. PREPARED and the
  // activation must carry that selected capture through the retained launch.
  const pending = await beginPendingSourceStart({ stackBaseDir, activation: true, repoDir });
  t.after(() => pending.dispose());
  await activatePreparedSourceRuntimeSelection({
    stackBaseDir, components: { server: { ...built, sourceCapture: capture(next) } }, pending,
  });
  assert.deepEqual(await spawnSelected(), [next.revision, 'kept']);

});

test('committed dev attestations follow the captured bytes and omit a stale or dirty checkout claim', async t => {
  const { readCommittedServerSourceCapture } = await import('../../build/build_source_runtime.mjs');
  const { createHash } = await import('node:crypto');
  const { fixture, repoDir, first, next } = await setupRevisions(t);
  const entrypoint = fixture.path('runtime/apps/server/src/index.mjs');
  const recordPath = fixture.path('runtime/source-bundle.json');
  const capture = { inputIdentity: 'a'.repeat(64), capturedAt: '2026-12-21T11:50:00.000Z' };
  const publish = async bytes => {
    await writeFile(recordPath, JSON.stringify({
      entrypoint, identity: 'fixture', sourceCapture: capture,
      sourceInputDigests: { 'source.txt': createHash('sha256').update(bytes).digest('hex') },
    }));
  };
  await mkdir(dirname(entrypoint), { recursive: true });
  const launched = { entrypoint, identity: 'fixture', sourceCapture: capture };
  const env = { HAPPIER_STACK_RUNTIME_MODE: 'committed' };
  const read = () => readCommittedServerSourceCapture({ repoDir, built: launched, env });

  await publish('first revision');
  assert.equal((await read()).revision, undefined, `the old generation must not claim ${next.revision}`);
  await publish('next revision');
  assert.deepEqual(await read(), { ...capture, revision: next.revision, overlayDigest: null });
  assert.notEqual(next.revision, first.revision);
  const mirrorCapture = await readCommittedServerSourceCapture({ repoDir, built: launched,
    env: { ...env, HAPPIER_STACK_SOURCE_MIRROR: '1' } });
  assert.equal(mirrorCapture.revision, undefined);
  await writeFile(fixture.path('repo/source.txt'), 'overlay');
  await publish('overlay');
  assert.equal((await read()).revision, undefined, 'matching dirty bytes are not a committed revision');
});

test('each source launch overrides inherited release identity and omits it for overlays and checkout captures', async t => {
  const fixture = await createTempFixture(t);
  const entrypoint = fixture.path('entry.mjs');
  await writeFile(entrypoint, "console.log(JSON.stringify([process.env.HAPPIER_RELEASE_SOURCE_SHA, process.env.FIXTURE_GENERATION_ENV]));\n");
  const built = { entrypoint, env: { FIXTURE_GENERATION_ENV: 'kept' } };
  const sha = 'a'.repeat(40);
  const spawnCapture = sourceCapture => {
    const spec = resolveServerRuntimeLaunchSpec({ sourceRuntimeLaunch: { ...built, sourceCapture },
      migrationsEnabled: false });
    const child = execFileSync(spec.command, spec.args, {
      env: { HAPPIER_RELEASE_SOURCE_SHA: 'b'.repeat(40), ...spec.env }, encoding: 'utf8',
    });
    return JSON.parse(child);
  };
  assert.deepEqual(spawnCapture({ revision: sha, overlayDigest: null }), [sha, 'kept']);
  assert.deepEqual(spawnCapture({ revision: sha, overlayDigest: 'c'.repeat(64) }), [null, 'kept']);
  assert.deepEqual(spawnCapture({}), [null, 'kept']);
});

test('the existing PREPARED summary carries full revisions and distinguishes an overlay from none', () => {
  const first = { revision: 'a'.repeat(40), overlayDigest: null };
  const overlay = { revision: 'b'.repeat(40), overlayDigest: 'c'.repeat(64) };
  const time = '2026-12-21T11:50:00.000Z';
  const summary = formatSourceRuntimeSourceTimes({ server: time, ui: time }, {
    server: { ...overlay, inputIdentity: 'a'.repeat(64), capturedAt: time },
    ui: { ...first, inputIdentity: 'b'.repeat(64), capturedAt: time },
  });
  assert.ok(summary.includes(`rev server=${overlay.revision} ui=${first.revision}`), summary);
  assert.ok(summary.includes(`overlay server=${overlay.overlayDigest} ui=none`), summary);
  assert.equal(summary.split('\n').length, 1);
});
