import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { downloadReleaseAssetWithRetry, transferReleaseAssets } from '../pipeline/github/lib/release-asset-transfer.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('release assets transfer four at a time and settle before a failure ends the batch', async () => {
  const refusal = new Error('refused');
  let active = 0;
  let most = 0;
  /** @type {number[]} */
  const settled = [];
  await assert.rejects(transferReleaseAssets([1, 2, 3, 4, 5, 6, 7, 8, 9], async (asset) => {
    active += 1;
    most = Math.max(most, active);
    await new Promise((resolve) => setTimeout(resolve, asset === 5 ? 0 : 5));
    active -= 1;
    if (asset === 5) throw refusal;
    settled.push(asset);
  }), (error) => error === refusal);
  assert.equal(most, 4);
  assert.equal(active, 0);
  assert.deepEqual(settled.sort(), [1, 2, 3, 4, 6, 7, 8]);
});

for (const status of [403, 404]) {
  test(`shared asset download refuses HTTP ${status} without retrying`, async () => {
    let attempts = 0;
    const refusal = new Error(`gh: Not Found (HTTP ${status}) unexpected end of JSON input`);
    await assert.rejects(downloadReleaseAssetWithRetry({ name: 'asset', policy: { retries: 3, retryDelayMs: 1, timeoutMs: 1000 }, download() { attempts += 1; throw refusal; } }), (error) => error === refusal);
    assert.equal(attempts, 1);
  });
}

test('shared asset download does not retry an integrity error containing an asset ID', async () => {
  let attempts = 0;
  const refusal = new Error('asset 404 checksum mismatch');
  await assert.rejects(downloadReleaseAssetWithRetry({ name: 'asset', policy: { retries: 3, retryDelayMs: 1, timeoutMs: 1000 }, download() { attempts += 1; throw refusal; } }), (error) => error === refusal);
  assert.equal(attempts, 1);
});

for (const failure of ['unexpected end of JSON input', 'read: connection reset by peer', 'truncated-json', 'persistent', 'HTTP 403', 'HTTP 404', 'snapshot-changed']) {
  test(`candidate asset downloader recovers bounded transport/parse errors: ${failure}`, (t) => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'happier-gh-reads-'));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const bin = path.join(tmp, 'bin'); mkdirSync(bin);
    const log = path.join(tmp, 'calls.jsonl');
    writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = process.env.TEST_GH_LOG;
const previous = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\\n').filter(Boolean).map(JSON.parse) : [];
fs.appendFileSync(log, JSON.stringify(args) + '\\n');
const endpoint = args[1];
const attempt = previous.filter((call) => call[1] === endpoint).length + 1;
if (attempt === 1 && process.env.TEST_GH_FAILURE === 'truncated-json' && !endpoint.endsWith('/assets/42')) { process.stdout.write('{'); process.exit(0); }
if (process.env.TEST_GH_FAILURE === 'persistent' || (attempt === 1 && process.env.TEST_GH_FAILURE !== 'snapshot-changed')) {
  process.stdout.write('partial');
  process.stderr.write(['persistent', 'truncated-json'].includes(process.env.TEST_GH_FAILURE) ? 'unexpected end of JSON input' : process.env.TEST_GH_FAILURE);
  process.exit(1);
}
if (endpoint.endsWith('/assets/42')) { process.stdout.write('complete-bytes'); process.exit(0); }
process.stdout.write(JSON.stringify({id: 7, tag_name: 'cli-v1.2.3', draft: false, assets: [{id: 42, name: process.env.TEST_GH_FAILURE === 'snapshot-changed' && endpoint.endsWith('/releases/7') ? 'changed.tar.gz' : 'candidate.tar.gz'}]}));
`, { mode: 0o755 });
    writeFileSync(path.join(bin, 'node'), `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args.some(arg => arg.endsWith('/verify-release-candidate-identity.mjs'))) process.exit(0);
const result = spawnSync(${JSON.stringify(process.execPath)}, args, { stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
`, { mode: 0o755 });
    const workspace = path.join(tmp, 'workspace'); mkdirSync(workspace);
    symlinkSync(repoRoot, path.join(workspace, '.release-control'));
    const output = path.join(tmp, 'output');
    const source = readFileSync(path.join(repoRoot, '.github/actions/verify-immutable-release-candidate/action.yml'), 'utf8');
    const run = source.split('      run: |\n')[1].split('    - name:')[0].split('\n').map((line) => line.replace(/^        /, '')).join('\n');
    const result = spawnSync('bash', ['-c', run], {
      cwd: repoRoot, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_GH_LOG: log, TEST_GH_FAILURE: failure, HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS: '1', GITHUB_OUTPUT: output, GITHUB_WORKSPACE: workspace, RUNNER_TEMP: tmp, REPOSITORY: 'owner/repo', RELEASE_CHANNEL: 'production', CANDIDATE_SOURCE_SHA: 'a'.repeat(40), CANDIDATE_PRODUCT: 'cli', CANDIDATE_VERSION: '1.2.3' },
    });
    const directory = existsSync(output) ? readFileSync(output, 'utf8').match(/^candidate_dir=(.+)$/m)?.[1] : path.join(tmp, 'candidate');
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : [];
    if (failure === 'snapshot-changed') {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /changed while its assets were being downloaded/);
      assert.equal(calls.length, 3, 'snapshot drift must not retry an integrity check');
    } else if (failure === 'persistent' || failure.startsWith('HTTP ')) {
      assert.notEqual(result.status, 0);
      assert.equal(calls.length, failure === 'persistent' ? 3 : 1, result.stderr);
      assert.equal(existsSync(path.join(directory, 'candidate.tar.gz')), false);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(path.join(directory, 'candidate.tar.gz'), 'utf8'), 'complete-bytes');
      assert.equal(calls.filter((call) => call[1].endsWith('/assets/42')).length, 2);
      assert.match(result.stderr, /retrying/);
    }
  });
}
