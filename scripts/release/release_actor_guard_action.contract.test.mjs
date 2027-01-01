import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import YAML from 'yaml';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('release-actor-guard action supports trusted actors and URL-encodes actor paths', async () => {
  const actionPath = resolve(repoRoot, '.github', 'actions', 'release-actor-guard', 'action.yml');
  const raw = fs.readFileSync(actionPath, 'utf8');

  assert.match(raw, /\n\s*trusted_actors:\n/, 'action.yml must define a trusted_actors input');
  assert.match(raw, /INPUT_TRUSTED_ACTORS/, 'action should pass trusted_actors into the parameter step env');
  assert.match(raw, /\|@uri/, 'action should URL-encode actor when building GitHub API URLs');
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
    env: { PATH: bin + delimiter + process.env.PATH, ACTOR: 'octo', ORG: 'happier-dev', TEAM_SLUG: 'release-admins',
      INPUT_TRUSTED_ACTORS: '', APP_TOKEN: 'app-token-for-test', REPO: 'happier-dev/happier', REPO_TOKEN: 'repo-token-for-test',
      MEMBERSHIP: membership, PERMISSION: permission },
  });
  assert.equal(authorize('{"state":"active","role":"member"}', 'read').status, 0);
  for (const membership of ['{"state":"pending","role":"member"}', '{"role":"member"}', 'not json', '{"state":"active"}\ninvalid']) {
    const refused = authorize(membership, 'write');
    assert.equal(refused.status, 1, membership);
    assert.match(refused.stderr, /not authorized/);
    assert.equal(authorize(membership, 'admin').status, 0, membership);
  }
});

test('release actor admission restricts the Actions bot to schedule and admits the release App', (t) => {
  const action = YAML.parse(fs.readFileSync(resolve(repoRoot, '.github/actions/release-actor-guard/action.yml'), 'utf8'));
  const params = action.runs.steps.find(step => step.id === 'params');
  const verify = action.runs.steps.find(step => step.name === 'Verify triggering actor is in release admin team');
  const dir = fs.mkdtempSync(resolve(tmpdir(), 'release-actor-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = resolve(dir, 'output');

  for (const [event, original, triggering, allowed] of [
    ['schedule', 'github-actions[bot]', 'github-actions[bot]', true],
    ['workflow_dispatch', 'github-actions[bot]', 'github-actions[bot]', false],
    ['workflow_dispatch', 'github-actions', 'github-actions', false],
    ['workflow_dispatch', 'happier-release-bot[bot]', 'happier-release-bot[bot]', true],
    ['workflow_dispatch', 'happier-release-bot[bot]', 'untrusted-rerunner', false],
    ['push', 'happier-release-bot[bot]', 'happier-release-bot[bot]', true],
  ]) {
    fs.writeFileSync(output, '');
    const env = {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      GITHUB_EVENT_NAME: event,
      GITHUB_ACTOR: original,
      GITHUB_TRIGGERING_ACTOR: triggering,
      GITHUB_REPOSITORY_OWNER: 'happier-dev',
      INPUT_TRUSTED_ACTORS: action.inputs.trusted_actors.default,
    };
    const resolution = spawnSync('bash', ['-c', params.run], { env, encoding: 'utf8' });
    assert.equal(resolution.status, 0, resolution.stderr);
    const outputs = Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
    const admission = spawnSync('bash', ['-c', verify.run], { encoding: 'utf8', env: {
      ...env,
      ACTOR: outputs.actor,
      ORG: outputs.org,
      TEAM_SLUG: outputs.team_slug,
      TRUSTED_ACTOR: outputs.trusted_actor,
      APP_TOKEN: '',
      REPO_TOKEN: '',
    } });
    assert.equal(admission.status === 0, allowed, `${event}: ${triggering}: ${admission.stdout}${admission.stderr}`);
  }
});

test('the hosted release coordinator receives the release App credentials for node dispatch', () => {
  const coordinator = YAML.parse(fs.readFileSync(resolve(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  const run = coordinator.jobs.coordinator.steps.find(step => step.run?.includes('release --run hosted'));
  assert.equal(run.env.RELEASE_BOT_APP_ID, '${{ secrets.RELEASE_BOT_APP_ID }}');
  assert.equal(run.env.RELEASE_BOT_PRIVATE_KEY, '${{ secrets.RELEASE_BOT_PRIVATE_KEY }}');
});

test('release jobs reading environment-only App credentials use release-shared', () => {
  const workflow = YAML.parse(fs.readFileSync(resolve(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  const consumers = [];
  for (const [id, job] of Object.entries(workflow.jobs)) {
    const values = [job.env, job.secrets, ...((job.steps ?? []).flatMap(step => [step.env, step.with, step.run]))];
    if (!values.some(value => /secrets\.(?:RELEASE_BOT_APP_ID|RELEASE_BOT_PRIVATE_KEY)\b/u.test(JSON.stringify(value)))) continue;
    consumers.push(id);
    assert.equal(job.environment?.name ?? job.environment, 'release-shared', id);
  }
  assert.ok(consumers.includes('coordinator'));
});

test('every workflow dispatch step authenticates with a release App installation token', () => {
  const dir = resolve(repoRoot, '.github/workflows');
  // Invocations only: `--out-request` writes a request file without dispatching, and copying a script is not a call.
  const dispatchPattern = /gh workflow run |\/dispatches\b|node\s+\S*dispatch-(?:hosted-deploy|testflight-reconciliation)\.mjs/;
  const offenders = [];
  let seen = 0;
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.yml'))) {
    const workflow = YAML.parse(fs.readFileSync(resolve(dir, file), 'utf8'));
    for (const [jobId, job] of Object.entries(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if (typeof step.run !== 'string' || !dispatchPattern.test(step.run) || step.run.includes('--out-request')) continue;
        seen += 1;
        const token = step.env?.GH_TOKEN ?? step.env?.GITHUB_TOKEN ?? job.env?.GH_TOKEN ?? job.env?.GITHUB_TOKEN ?? '';
        const match = /^\$\{\{ steps\.([\w-]+)\.outputs\.token \}\}$/.exec(token);
        const mint = match && job.steps.find(candidate => candidate.id === match[1]);
        if (!mint?.uses?.startsWith('actions/create-github-app-token@') || mint.with?.['permission-actions'] !== 'write') {
          offenders.push(`${file}/${jobId}`);
        }
      }
    }
  }
  assert.ok(seen > 0, 'expected at least one dispatch step');
  assert.deepEqual(offenders, [], 'dispatch steps must not use github.token (the actor guard refuses github-actions[bot] outside schedule)');
});
