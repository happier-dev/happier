import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('the Docker publisher rejects the retired Iroh relay selector before running Docker', () => {
  const result = spawnSync(process.execPath, [
    'scripts/pipeline/docker/publish-images.mjs',
    '--channel', 'dev',
    '--sha', '0123456789abcdef0123456789abcdef01234567',
    '--registries', 'dockerhub',
    '--build-relay', 'false',
    '--build-dev-box', 'false',
    '--build-iroh-relay', 'true',
    '--dry-run',
  ], { encoding: 'utf8' });

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Unknown option.*--build-iroh-relay/);
  assert.doesNotMatch(result.stdout, /docker buildx build/);
});
