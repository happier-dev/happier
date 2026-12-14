import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runHostedNodes } from './run-release-operation.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

test('node execution reads its selection and exact artifact identity from the admitted request', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'admitted-node-execution-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const request = {
    controlSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    sourceSha: 'a'.repeat(40),
    repository: 'happier-dev/happier', environment: 'production', cliVersion: '1.2.3',
    nodes: ['terminal:issues'], upstream: { 'issues:snapshot': 21 },
  };
  const requestFile = join(operationDir, 'admitted-node.json');
  await writeFile(requestFile, JSON.stringify(request));
  await writeFile(join(operationDir, 'gh'), `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = join(process.argv.at(-1), 'release-node-issues-snapshot');
mkdirSync(dir);
writeFileSync(join(dir, 'issues.json'), '{}');
writeFileSync(join(dir, 'node-result.json'), JSON.stringify({ version: '1.2.3', sourceSha: process.env.FIXTURE_SOURCE_SHA }));
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${operationDir}:${process.env.PATH}`, GH_TOKEN: 'fixture', FIXTURE_SOURCE_SHA: 'b'.repeat(40) };
  t.mock.method(globalThis, 'fetch', () => assert.fail('an empty snapshot requires no GitHub writes'));
  const originalEnv = process.env;
  process.env = env;
  try {
    await assert.rejects(runHostedNodes({ repoRoot, requestFile, operationDir }), /artifact belongs to another release candidate/);
    env.FIXTURE_SOURCE_SHA = request.sourceSha;
    await runHostedNodes({ repoRoot, requestFile, operationDir });
  } finally {
    process.env = originalEnv;
  }
  const result = JSON.parse(await readFile(join(operationDir, 'results/release-node-terminal-issues/node-result.json'), 'utf8'));
  assert.deepEqual(result, { sourceSha: request.sourceSha, version: request.cliVersion });
});

test('npm node ingress admits source and CI and leaves immutable npm admission to the pack workflow', async (t) => {
  const { mkdir } = await import('node:fs/promises');
  const { admitHostedNodes } = await import('./run-release-operation.mjs');
  const root = await mkdtemp(join(tmpdir(), 'admitted-node-npm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-b', 'dev');
  await mkdir(join(root, 'apps/cli'), { recursive: true });
  await writeFile(join(root, 'apps/cli/package.json'), '{"version":"1.2.3"}');
  git('add', 'apps/cli/package.json');
  git('commit', '-m', 'fixture');
  git('remote', 'add', 'origin', root);
  const sha = git('rev-parse', 'HEAD');
  const repository = 'happier-dev/happier';
  const classifiers = ['ui', 'server', 'cli', 'stack', 'ui_e2e', 'server_db_contract', 'release_contracts',
    'installers_smoke', 'binary_smoke', 'cli_daemon_e2e', 'e2e_core', 'typecheck'];
  await writeFile(join(root, 'gh'), `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
if (process.argv[2] === 'api') console.log(JSON.stringify(${JSON.stringify({
  id: 21, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'hotfix/fixture',
  event: 'push', head_repository: { full_name: repository }, status: 'completed', conclusion: 'success',
})}));
else writeFileSync(join(process.argv.at(-1), 'ci-summary.json'), JSON.stringify(${JSON.stringify({
  schemaVersion: 1, runId: '21', sourceSha: sha, failures: [], lanes: [
    { id: 'ci_plan', result: 'success', outputs: Object.fromEntries(classifiers.map((id) => [`run_${id}`, 'false'])) },
    { id: 'trusted_ref_guard', result: 'success' },
    { id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_sha: sha, source_profile: 'stable', source_policy: 'production' } },
  ],
})}));
`, { mode: 0o755 });
  const githubOutput = join(root, 'outputs');
  const originalEnv = process.env;
  process.env = { ...originalEnv, PATH: `${root}:${originalEnv.PATH}`, GITHUB_OUTPUT: githubOutput, GH_TOKEN: 'fixture' };
  t.mock.method(globalThis, 'fetch', () => assert.fail('node ingress must leave published-candidate reads to npm admission'));
  try {
    await admitHostedNodes({
      repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_npm_fixture', placement: 'npm-oidc', nodes: 'npm:publish',
      context: { version: '1.2.3', deps: { 'shared:windows-launcher': 23 } },
    }, { repoRoot: root, output: join(root, 'admitted-node.json') });
  } finally {
    process.env = originalEnv;
  }
  const outputs = Object.fromEntries((await readFile(githubOutput, 'utf8')).trim().split('\n').map((line) => line.split('=')));
  assert.equal(outputs.version, '1.2.3');
  assert.equal(outputs.tag, 'latest');
  assert.equal(outputs.promotion_source_ref, sha);
  assert.equal(outputs.launcher_run, '23');
});

test('hosted CLI release notes travel only with immutable publication and rolling promotion', async () => {
  const { projectHostedReleaseNodeInputs } = await import('./run-release-operation.mjs');
  const { RELEASE_NODES } = await import('./release-graph.mjs');
  const releaseMessage = 'Approved release notes\n'.repeat(1_500);
  const request = { releaseMessage, cliVersion: '1.2.3', ciRunId: '23', sourceContractsResult: 'success' };
  const notesConsumers = [];
  for (const node of RELEASE_NODES.filter((node) => !node.workflow)) {
    const { nodes } = projectHostedReleaseNodeInputs([node], request, () => undefined);
    const context = JSON.parse(nodes);
    if (context.releaseMessage !== undefined) {
      assert.equal(context.releaseMessage, releaseMessage);
      notesConsumers.push(node.id);
    }
  }
  assert.deepEqual(notesConsumers, ['cli:publish', 'cli:promote']);
});
