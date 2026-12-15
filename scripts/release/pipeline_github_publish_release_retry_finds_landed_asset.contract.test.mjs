import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('an immutable upload retry accepts the asset its timed-out attempt already stored, then audits its bytes', () => {
  const tmp = fs.mkdtempSync(resolve(os.tmpdir(), 'happier-publish-release-landed-asset-'));
  const binDir = resolve(tmp, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const ghLog = resolve(tmp, 'gh.log');
  const firstUploadMarker = resolve(tmp, 'first-upload-started');
  const asset = resolve(tmp, 'asset.txt');
  fs.writeFileSync(ghLog, '', 'utf8');
  fs.writeFileSync(asset, 'hello\n', 'utf8');

  const ghPath = resolve(binDir, 'gh');
  fs.writeFileSync(ghPath, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(ghLog)};
const firstUploadMarker = ${JSON.stringify(firstUploadMarker)};
const asset = ${JSON.stringify(asset)};
fs.appendFileSync(logFile, \`gh \${args.join(' ')}\\n\`);

if (args[0] === 'release' && args[1] === 'view') {
  process.stdout.write('55');
  process.exit(0);
}
if (args[0] === 'api' && args[1].includes('/git/ref/tags/')) {
  console.log('0123456789abcdef0123456789abcdef01234567');
  process.exit(0);
}
if (args[0] === 'api' && args[1].endsWith('/releases/55')) {
  console.log(JSON.stringify({ id: 55, tag_name: 'cli-v0.2.10-dev.test', draft: true, assets: fs.existsSync(firstUploadMarker) ? [{ id: 8, name: 'asset.txt' }] : [] }));
  process.exit(0);
}

if (args[0] === 'release' && args[1] === 'upload') {
  try {
    fs.closeSync(fs.openSync(firstUploadMarker, 'wx'));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    // Release run 45621013081: the stalled first transfer had reached GitHub.
    process.stderr.write('HTTP 422: Validation Failed\\nReleaseAsset.name already exists\\n');
    process.exit(1);
  }
  process.exit(0);
}

if (args[0] === 'api' && args[1].endsWith('/releases/assets/8')) {
  process.stdout.write(fs.readFileSync(asset));
}
`, { encoding: 'utf8', mode: 0o755 });

  execFileSync(
    process.execPath,
    [
      resolve(repoRoot, 'scripts', 'pipeline', 'github', 'publish-release.mjs'),
      '--tag', 'cli-v0.2.10-dev.test',
      '--title', 'Happier CLI v0.2.10-dev.test',
      '--target-sha', '0123456789abcdef0123456789abcdef01234567',
      '--prerelease', 'true',
      '--rolling-tag', 'false',
      '--generate-notes', 'true',
      '--assets', asset,
    ],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        GH_REPO: 'test/test',
        GH_TOKEN: 'dummy',
        GITHUB_REPOSITORY: '',
        HAPPIER_PIPELINE_GH_RELEASE_TRANSFER_TIMEOUT_MS: '1000',
        HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRIES: '3',
        HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS: '10',
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10_000,
    },
  );

  const log = fs.readFileSync(ghLog, 'utf8');
  assert.equal(
    log.match(/gh release upload cli-v0\.2\.10-dev\.test /g)?.length ?? 0,
    2,
    'expected one retry after the timed-out transfer',
  );
  assert.match(log, /gh api repos\/test\/test\/releases\/assets\/8 -H Accept: application\/octet-stream/, 'expected the landed asset to be audited');
  assert.match(log, /gh api -X PATCH repos\/test\/test\/releases\/55 -F draft=false -f make_latest=false/, 'expected the audited draft to be published');
});
