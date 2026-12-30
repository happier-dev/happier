import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('release-actor-guard action supports trusted actors and URL-encodes actor paths', async () => {
  const actionPath = resolve(repoRoot, '.github', 'actions', 'release-actor-guard', 'action.yml');
  const raw = fs.readFileSync(actionPath, 'utf8');
  const action = YAML.parse(raw);

  assert.match(raw, /\n\s*trusted_actors:\n/, 'action.yml must define a trusted_actors input');
  assert.match(raw, /INPUT_TRUSTED_ACTORS/, 'action should pass trusted_actors into the verify step env');
  assert.match(raw, /\|@uri/, 'action should URL-encode actor when building GitHub API URLs');
  const token = action.runs.steps.find(
    (step) => String(step.uses ?? '').startsWith('actions/create-github-app-token@'),
  );
  assert.equal(
    token.uses,
    'actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc',
  );
  assert.equal(token.with.owner, '${{ steps.params.outputs.org }}');
  assert.equal(token.with.repositories, '${{ github.event.repository.name }}');
  assert.equal(token.with['permission-members'], 'read');
  assert.match(token.if, /trusted_actor/);
});

test('release-actor-guard retries transient GitHub API failures at its shared HTTP boundary', () => {
  const actionPath = resolve(repoRoot, '.github', 'actions', 'release-actor-guard', 'action.yml');
  const raw = fs.readFileSync(actionPath, 'utf8');

  assert.match(raw, /github_api_status\(\)/, 'the action should own GitHub API retry policy in one helper');
  assert.match(raw, /--retry 3/);
  assert.match(raw, /--retry-delay 1/);
  assert.match(raw, /--retry-max-time 90/);
  assert.match(raw, /--retry-all-errors/);
  assert.equal((raw.match(/\bcurl /g) ?? []).length, 1, 'all guard API reads should use the shared retrying helper');
});

test('release-actor-guard fails over from exhausted collaborator REST failures to exact GraphQL admin evidence', () => {
  const actionPath = resolve(repoRoot, '.github', 'actions', 'release-actor-guard', 'action.yml');
  const raw = fs.readFileSync(actionPath, 'utf8');

  assert.match(raw, /429\|5\?\?/);
  assert.match(raw, /https:\/\/api\.github\.com\/graphql/);
  assert.match(raw, /collaborators\(query:\$login,first:20\)/);
  assert.match(raw, /\.node\.login\s*\|\s*ascii_downcase/);
  assert.match(raw, /"ADMIN"/);
});

test('only an active team membership authorizes; an open invitation needs repository admin', { skip: process.platform === 'win32' }, (t) => {
  const action = YAML.parse(fs.readFileSync(resolve(repoRoot, '.github', 'actions', 'release-actor-guard', 'action.yml'), 'utf8'));
  const guard = action.runs.steps.find((step) => step.name === 'Verify triggering actor is in release admin team');
  const bin = fs.mkdtempSync(join(tmpdir(), 'happier-actor-guard-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  // curl is the GitHub boundary; the step's own script stays real.
  fs.writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    https://*) url="$1" ;;
  esac
  shift
done
case "$url" in
  */memberships/*) printf '%s' "$MEMBERSHIP" > "$out" ;;
  */permission) printf '{"permission":"%s"}' "$PERMISSION" > "$out" ;;
esac
printf 200
`, { mode: 0o755 });
  const authorize = (membership, permission) => spawnSync('bash', ['-c', guard.run], {
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH, ACTOR: 'octo', ORG: 'happier-dev', TEAM_SLUG: 'release-admins',
      INPUT_TRUSTED_ACTORS: '', APP_TOKEN: 'app-token-for-test', REPO: 'happier-dev/happier', REPO_TOKEN: 'repo-token-for-test',
      MEMBERSHIP: membership, PERMISSION: permission },
  });
  assert.equal(authorize('{"state":"active","role":"member"}', 'read').status, 0);
  for (const membership of ['{"state":"pending","role":"member"}', '{"role":"member"}', 'not json']) {
    const refused = authorize(membership, 'write');
    assert.equal(refused.status, 1, membership);
    assert.match(refused.stderr, /not authorized/);
    assert.equal(authorize(membership, 'admin').status, 0, membership);
  }
});

test('deploy workflows trust the release bot actor for push-triggered deployments', async () => {
  const deployOnPath = resolve(repoRoot, '.github', 'workflows', 'deploy-on-deploy-branch.yml');
  const deployPath = resolve(repoRoot, '.github', 'workflows', 'deploy.yml');

  const deployOnRaw = fs.readFileSync(deployOnPath, 'utf8');
  const deployRaw = fs.readFileSync(deployPath, 'utf8');

  assert.match(
    deployOnRaw,
    /trusted_actors:\s*happier-release-bot\[bot\]/,
    'deploy-on-deploy-branch should trust the release bot actor so deploy-branch pushes can deploy',
  );
  assert.match(
    deployRaw,
    /trusted_actors:\s*happier-release-bot\[bot\]/,
    'deploy workflow should trust the release bot actor so workflow_call can deploy',
  );
});
