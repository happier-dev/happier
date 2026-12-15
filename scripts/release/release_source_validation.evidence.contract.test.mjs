import { planGraph } from '../pipeline/release/release-graph.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('unsigned server preparation defers source contracts to the admitted finalize phase', () => {
  const result = spawnSync(process.execPath, ['scripts/pipeline/release/publish-server-runtime.mjs', '--channel', 'preview', '--phase', 'build-candidate', '--run-contracts', 'false', '--check-installers', 'false', '--dry-run'], {
    cwd: repoRoot, encoding: 'utf8', env: { ...process.env, GH_REPO: 'happier-dev/happier', GH_TOKEN: '', HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT: '', HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: {}, npm: {} }) },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /test:release:contracts/u);
});

test('one publisher phase admission rejects mixed unsigned, prepared, retry and resume requests before effects', async () => {
  const { validatePublisherPhaseInputs } = await import('../pipeline/release/lib/release-arguments.mjs');
  assert.equal(typeof validatePublisherPhaseInputs, 'function');
  const exact = { authorizedSha: 'a'.repeat(40) };
  for (const phase of [{}, { preparationOnly: true }, { preparedVersion: '0.2.0' }]) {
    assert.doesNotThrow(() => validatePublisherPhaseInputs({ ...exact, ...phase }));
  }
  for (const phase of [{ preparationOnly: true }, { preparedVersion: '0.2.0' }]) {
    for (const recovery of [{ retryVersion: '0.2.0' }, { resumeVersion: '0.2.0' }]) {
      assert.throws(() => validatePublisherPhaseInputs({ ...exact, ...phase, ...recovery }), /mutually exclusive/);
    }
    for (const authorizedSha of ['', 'dev', 'A'.repeat(40)]) assert.throws(() => validatePublisherPhaseInputs({ ...phase, authorizedSha }), /authorized_sha/);
  }
  assert.throws(() => validatePublisherPhaseInputs({ ...exact, preparationOnly: true, preparedVersion: '0.2.0' }), /mutually exclusive/);
});
