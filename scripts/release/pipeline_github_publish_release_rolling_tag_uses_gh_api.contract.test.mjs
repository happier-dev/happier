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

test('pipeline GitHub rolling release reconciles PATCH for the exact tag and release target', (t) => {
  const tmp = fs.mkdtempSync(resolve(os.tmpdir(), 'happier-publish-release-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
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
  if [ "$2" = "repos/test/test/releases/tags/dev-test" ] && [ "$3" = "--jq" ] && [ "$4" != ".id" ]; then
    printf '%s' '{"assets":[{"id":91,"name":"old.apk"},{"id":92,"name":"native-fingerprint-ios-publicdev.json"}]}' | jq -r "$4"
    exit 0
  fi
  if [ "$2" = "-X" ] && [ "$3" = "PATCH" ]; then
    case "$4" in
      */git/refs/tags/dev-test) marker="${ghLog}.tag-updated" ;;
      */releases/123) marker="${ghLog}.target-updated" ;;
    esac
    if [ ! -f "$marker" ]; then
      : > "$marker"
      echo "unexpected end of JSON input" >&2
      exit 1
    fi
    : > "$marker.landed"
    exit 0
  fi
  if echo "$*" | grep -q "repos/test/test/git/ref/tags/dev-test"; then
    if [ -f "${ghLog}.tag-updated.landed" ]; then
      echo "0123456789abcdef0123456789abcdef01234567"
    else
      echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    fi
    exit 0
  fi
  if echo "$*" | grep -q "repos/test/test/releases/tags/dev-test --jq .id"; then
    echo "123"
    exit 0
  fi
  if echo "$*" | grep -q "repos/test/test/releases/123 --jq .target_commitish"; then
    if [ -f "${ghLog}.target-updated.landed" ]; then
      echo "0123456789abcdef0123456789abcdef01234567"
    else
      echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    fi
    exit 0
  fi
  exit 0
fi

exit 0
`,
  );

  const env = {
    ...process.env,
    GH_REPO: 'test/test',
    GH_TOKEN: 'dummy',
    GITHUB_REPOSITORY: '',
    HAPPIER_PIPELINE_GH_MUTATION_CONFIRM_RETRY_DELAY_MS: '0',
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
  };

  execFileSync(
    process.execPath,
    [
      resolve(repoRoot, 'scripts', 'pipeline', 'github', 'publish-release.mjs'),
      '--tag',
      'dev-test',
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
      'Approved exact candidate notes.',
      '--notes',
      'Rolling dev build.',
      '--prune-assets',
      'true',
      '--preserve-assets',
      'native-fingerprint-ios-publicdev.json',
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
  assert.match(log, /gh api -X PATCH repos\/test\/test\/git\/refs\/tags\/dev-test/);
  // `force` must be a JSON boolean, not the string "true" (GitHub API rejects `-f force=true` with HTTP 422).
  assert.match(log, /\s-F\s+force=true\b/);
  assert.doesNotMatch(log, /\s-f\s+force=true\b/);
  assert.match(log, /gh release create dev-test --latest=false --prerelease --title Dev Test --notes Approved exact candidate notes\./);
  assert.match(
    log,
    /gh api -X PATCH repos\/test\/test\/releases\/123 -f target_commitish=0123456789abcdef0123456789abcdef01234567/,
    'the rolling GitHub Release object must bind the same exact SHA as its tag ref',
  );
  assert.match(log, /gh api repos\/test\/test\/releases\/123 --jq \.target_commitish/);
  assert.equal((log.match(/PATCH .*git\/refs\/tags\/dev-test/g) ?? []).length, 2);
  assert.equal((log.match(/PATCH .*releases\/123/g) ?? []).length, 2);
  assert.match(log, /gh release edit dev-test --latest=false --title Dev Test --notes Approved exact candidate notes\./);
  assert.doesNotMatch(log, /--generate-notes/);
  assert.doesNotMatch(log, /Rolling dev build\.|Full diff:|### Commits/);

  assert.match(log, /DELETE repos\/test\/test\/releases\/assets\/91/);
  assert.doesNotMatch(log, /DELETE repos\/test\/test\/releases\/assets\/92/);

  const gitCalls = fs.readFileSync(gitLog, 'utf8');
  assert.doesNotMatch(gitCalls, /\bgit push\b/);
});
