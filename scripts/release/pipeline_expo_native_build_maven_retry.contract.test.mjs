import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { artifactPreparationProcessBoundary } from '../pipeline/expo/nativeArtifactTestkit.mjs';
import { spawnSync } from 'node:child_process';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const maven429 = "[RUN_GRADLEW] > Could not GET 'https://repo.maven.apache.org/maven2/com/google/code/gson/gson/2.9.1/gson-2.9.1.pom'. Received status code 429 from server: Too Many Requests";

function runBuild(t, { failure = maven429, failures = 1, mode = 'local', stream = 'stderr' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-native-maven-retry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  const attempts = path.join(dir, 'attempts');
  const outJson = path.join(dir, 'out.json');
  const artifact = path.join(dir, 'app.apk');
  // Only EAS's external process is replaced; native-build's real orchestration runs.
  fs.writeFileSync(path.join(binDir, 'npx'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('fingerprint:generate')) {
  console.log(JSON.stringify({ hash: 'fp-maven-retry', sources: [], fileHookTransformConfig: {} }));
  process.exit(0);
}
const attempts = process.env.RETRY_TEST_ATTEMPTS;
const attempt = fs.existsSync(attempts) ? Number(fs.readFileSync(attempts, 'utf8')) + 1 : 1;
fs.writeFileSync(attempts, String(attempt));
if (attempt <= Number(process.env.RETRY_TEST_FAILURES)) {
  process[process.env.RETRY_TEST_STREAM].write(process.env.RETRY_TEST_FAILURE + '\\n');
  process.exit(1);
}
fs.writeFileSync(args[args.indexOf('--output') + 1], Buffer.alloc(1_000_001));
`, { mode: 0o700 });
  const result = spawnSync(process.execPath, [
    path.join(repoRoot, 'scripts/pipeline/expo/native-build.mjs'),
    '--platform', 'android', '--profile', 'preview-apk', '--build-mode', mode,
    '--artifact-out', artifact, '--out', outJson, '--dump-view', 'false',
  ], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_OPTIONS: artifactPreparationProcessBoundary(dir),
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
      EXPO_TOKEN: 'test-token',
      HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: 'false',
      RETRY_TEST_ATTEMPTS: attempts,
      RETRY_TEST_FAILURE: failure,
      RETRY_TEST_FAILURES: String(failures),
      RETRY_TEST_STREAM: stream,
    },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return {
    ...result,
    attempts: Number(fs.readFileSync(attempts, 'utf8')),
    metadata: fs.existsSync(outJson) ? JSON.parse(fs.readFileSync(outJson, 'utf8')) : null,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

test('local Android retries Maven Central GET 429 once and publishes successful build metadata', (t) => {
  const result = runBuild(t);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.attempts, 2);
  assert.equal(result.metadata.mode, 'local');
  assert.equal(result.metadata.platform, 'android');
  assert.match(result.output, /retrying.*Maven Central.*429/i);
});

test('local Android stops after its one visible Maven Central retry', (t) => {
  const result = runBuild(t, { failures: 3, stream: 'stdout' });
  assert.equal(result.status, 1, result.output);
  assert.equal(result.attempts, 2);
  assert.equal(result.metadata, null);
  assert.equal((result.output.match(/retrying.*Maven Central.*429/gi) ?? []).length, 1);
  assert.ok(result.output.includes(maven429));
});

test('local Android does not retry neighboring or generic failures', async (t) => {
  for (const [name, failure] of [
    ['another HTTP status', maven429.replace('429', '503')],
    ['another repository', maven429.replace('repo.maven.apache.org/maven2', 'example.com/maven2')],
    ['another Gradle operation', maven429.replace('Could not GET', 'Could not HEAD')],
    ['generic HTTP 429', 'Received status code 429 from server: Too Many Requests'],
    ['unrelated 429 elsewhere in output', maven429.replace('429', '503') + '\nReceived status code 429 from server: Too Many Requests'],
  ]) {
    await t.test(name, (t) => {
      const result = runBuild(t, { failure });
      assert.equal(result.status, 1, result.output);
      assert.equal(result.attempts, 1);
      assert.equal(result.metadata, null);
      assert.doesNotMatch(result.output, /retrying/i);
    });
  }
});

test('cloud Android does not retry even when output contains the Maven Central signature', (t) => {
  const result = runBuild(t, { mode: 'cloud' });
  assert.equal(result.status, 1, result.output);
  assert.equal(result.attempts, 1);
  assert.equal(result.metadata, null);
  assert.doesNotMatch(result.output, /retrying/i);
});
