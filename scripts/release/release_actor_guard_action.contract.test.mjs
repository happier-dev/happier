import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import YAML from 'yaml';
import { dirname, resolve } from 'node:path';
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

test('guarded release dispatches use an Actions-write release App installation token', async () => {
  for (const [file, jobId, target] of [
    ['release-channel.yml', 'ios_testflight', 'build-ui-mobile-local.yml'],
    ['release-channel.yml', 'publish_ui_desktop', 'build-tauri.yml'],
    ['build-ui-mobile-local.yml', 'dispatch_testflight_reconciliation', 'dispatch-testflight-reconciliation.mjs'],
    ['publish-ui-mobile-dev.yml', 'dispatch_testflight_reconciliation', 'dispatch-testflight-reconciliation.mjs'],
  ]) {
    const workflow = YAML.parse(fs.readFileSync(resolve(repoRoot, '.github/workflows', file), 'utf8'));
    const job = workflow.jobs[jobId];
    const dispatch = job?.steps.find(step => step.run?.includes(target));
    assert.ok(dispatch, `${file}/${jobId} must dispatch ${target}`);
    const match = /^\$\{\{ steps\.(\w+)\.outputs\.token \}\}$/.exec(dispatch.env.GH_TOKEN);
    assert.ok(match, `${file}/${jobId} must pass an installation token`);
    if (target === 'dispatch-testflight-reconciliation.mjs') {
      assert.ok(job.steps.some(step => step.uses?.startsWith('actions/download-artifact@')));
      assert.equal(job.steps.find(step => step.uses?.startsWith('actions/checkout@'))?.with.ref,
        '${{ job.workflow_sha }}', 'dispatch must run control bytes on a clean runner');
    }
    const mint = job.steps.find(step => step.id === match[1]);
    assert.ok(mint?.uses?.startsWith('actions/create-github-app-token@'));
    assert.equal(mint.with['permission-actions'], 'write');
    assert.equal(mint.with['app-id'], '${{ secrets.RELEASE_BOT_APP_ID }}');
    assert.equal(job.environment, 'release-shared');
    assert.ok(job.steps.indexOf(mint) < job.steps.indexOf(dispatch));
  }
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
