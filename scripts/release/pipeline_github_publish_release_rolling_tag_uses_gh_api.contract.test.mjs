import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

function makeExecutable(filePath, content) {
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o755 });
}

test('pipeline GitHub rolling release reconciles alpha tag and release PATCH without falling back to git push', async () => {
  const tmp = fs.mkdtempSync(resolve(os.tmpdir(), 'happier-publish-release-'));
  const binDir = resolve(tmp, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const ghLog = resolve(tmp, 'gh.log');
  fs.writeFileSync(ghLog, '', 'utf8');

  const asset = resolve(tmp, 'asset.txt');
  fs.writeFileSync(asset, 'hello\n', 'utf8');

  const gitLog = resolve(tmp, 'git.log');
  fs.writeFileSync(gitLog, '', 'utf8');

  const gitPath = resolve(binDir, 'git');
  makeExecutable(
    gitPath,
    `#!/bin/sh
set -eu

echo "git $*" >> "${gitLog}"

cmd="$1"
shift || true

case "$cmd" in
  rev-parse)
    # Simulate no local tag ref.
    exit 1
    ;;
  push)
    echo "unexpected git push: $*" >&2
    exit 2
    ;;
  remote)
    if [ "$1" = "get-url" ] && [ "$2" = "origin" ]; then
      echo "https://github.com/test/test.git"
      exit 0
    fi
    exit 0
    ;;
  *)
    exit 0
    ;;
esac
`,
  );

  const ghPath = resolve(binDir, 'gh');
  makeExecutable(
    ghPath,
    `#!/bin/sh
set -eu

echo "gh $*" >> "${ghLog}"

if [ "$1" = "release" ] && [ "$2" = "view" ]; then
  # Simulate missing release (script should create it).
  exit 1
fi

if [ "$1" = "api" ]; then
  if [ "$2" = "-X" ] && [ "$3" = "PATCH" ]; then
    case "$4" in
      */git/refs/tags/*) marker="${tmp}/retry-tag" ;;
      */releases/123) marker="${tmp}/retry-release" ;;
      *) exit 2 ;;
    esac
    if [ ! -f "$marker" ]; then
      : > "$marker"
      echo 'unexpected end of JSON input' >&2
      exit 1
    fi
    : > "$marker.applied"
    exit 0
  fi
  # Return a deterministic old sha for the tag ref probe.
  if echo "$*" | grep -q "repos/test/test/git/ref/tags/cli-alpha"; then
    if [ -f "${tmp}/retry-tag.applied" ]; then
      echo "0123456789abcdef0123456789abcdef01234567"
      exit 0
    fi
    echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    exit 0
  fi
  if echo "$*" | grep -q "repos/test/test/releases/tags/cli-alpha --jq .id"; then
    echo "123"
    exit 0
  fi
  if echo "$*" | grep -q "repos/test/test/releases/123 --jq .target_commitish"; then
    if [ ! -f "${tmp}/retry-release.applied" ]; then
      echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      exit 0
    fi
    echo "0123456789abcdef0123456789abcdef01234567"
    exit 0
  fi
  exit 0
fi

exit 0
`,
  );

  const env = {
    ...process.env,
    HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_RETRY_DELAY_MS: '0',
    GH_REPO: 'test/test',
    GH_TOKEN: 'dummy',
    GITHUB_REPOSITORY: '',
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
  };

  execFileSync(
    process.execPath,
    [
      resolve(repoRoot, 'scripts', 'pipeline', 'github', 'publish-release.mjs'),
      '--tag',
      'cli-alpha',
      '--title',
      'Dev Test',
      '--target-sha',
      '0123456789abcdef0123456789abcdef01234567',
      '--prerelease',
      'true',
      '--rolling-tag',
      'true',
      '--generate-notes',
      'true',
      '--release-message',
      'Approved exact candidate notes',
      '--notes',
      'Rolling dev build.',
      '--prune-assets',
      'false',
      '--assets',
      asset,
    ],
    {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    },
  );

  const log = fs.readFileSync(ghLog, 'utf8');
  assert.match(log, /gh release create cli-alpha .*--notes Approved exact candidate notes/);
  assert.doesNotMatch(log, /gh release create cli-alpha .*--generate-notes/);
  assert.match(log, /gh release edit cli-alpha .*--notes Approved exact candidate notes/);
  assert.match(
    log,
    /gh api -X PATCH repos\/test\/test\/releases\/123 -f target_commitish=0123456789abcdef0123456789abcdef01234567/,
    'the rolling GitHub Release object must bind the same exact SHA as its tag ref',
  );
  assert.match(log, /gh api repos\/test\/test\/releases\/123 --jq \.target_commitish/);
  assert.doesNotMatch(log, /### Commits|Full diff|Rolling dev build/);
  assert.match(log, /gh api -X PATCH repos\/test\/test\/git\/refs\/tags\/cli-alpha/);
  // `force` must be a JSON boolean, not the string "true" (GitHub API rejects `-f force=true` with HTTP 422).
  assert.match(log, /\s-F\s+force=true\b/);
  assert.doesNotMatch(log, /\s-f\s+force=true\b/);
  assert.doesNotMatch(
    log,
    /gh release edit cli-alpha[\s\S]*\s--target\s/,
    'rolling release edits should keep target selection driven by the tag ref, not a raw commit SHA',
  );

  const patches = log.split('\n').filter((line) => line.startsWith('gh api -X PATCH '));
  assert.equal(patches.length, 4);
  assert.equal(patches[0], patches[1]);
  assert.equal(patches[2], patches[3]);
  const gitCalls = fs.readFileSync(gitLog, 'utf8');
  assert.doesNotMatch(gitCalls, /\bgit push\b/);
});
