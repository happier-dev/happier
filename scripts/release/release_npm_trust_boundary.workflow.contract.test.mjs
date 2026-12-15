import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflowPath = new URL('../../.github/workflows/release-npm.yml', import.meta.url);

async function loadWorkflow() {
  return YAML.parse(await readFile(workflowPath, 'utf8'));
}

function checkoutSteps(job) {
  return (job?.steps ?? []).filter((step) => step?.uses === 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262');
}

function assertTrustedControlCheckout(job, label) {
  const checkouts = checkoutSteps(job);
  assert.equal(checkouts.length, 1, `${label} must have one control checkout`);
  assert.equal(checkouts[0].with?.repository, '${{ job.workflow_repository }}', `${label} repository`);
  assert.equal(checkouts[0].with?.ref, '${{ job.workflow_sha }}', `${label} ref`);
  assert.equal(checkouts[0].with?.['persist-credentials'], false, `${label} credentials`);
  assert.equal(checkouts[0].with?.path, undefined, `${label} control checkout must own the workspace root`);
}

test('npm candidate packing is permission-minimized and secret-free', async () => {
  const workflow = await loadWorkflow();
  const candidate = workflow.jobs?.release;
  assert.ok(candidate);
  assert.equal(workflow.permissions?.contents, 'read');
  assert.deepEqual(candidate.permissions, { contents: 'read', actions: 'read' });
  assert.equal(candidate.environment, undefined);
  assert.doesNotMatch(
    JSON.stringify(candidate),
    /secrets\.|create-github-app-token|MINISIGN_|NODE_AUTH_TOKEN|NPM_TOKEN|id-token/,
  );

  const checkouts = checkoutSteps(candidate);
  assert.equal(checkouts.length, 2);
  const sourceCheckout = checkouts.find((step) => step.name === 'Checkout source ref');
  const controlCheckout = checkouts.find((step) => step.name === 'Checkout trusted npm release control');
  assert.equal(sourceCheckout?.with?.['persist-credentials'], false);
  assert.equal(sourceCheckout?.with?.ref, '${{ inputs.authorized_sha }}');
  assert.equal(sourceCheckout?.with?.['fetch-depth'], 1);
  assert.equal(controlCheckout?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(controlCheckout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(controlCheckout?.with?.path, 'trusted-control');
  assert.equal(controlCheckout?.with?.['persist-credentials'], false);
  assert.match(JSON.stringify(candidate), /trusted-control\/scripts\/pipeline\/npm\/release-packages\.mjs/);
});

test('a different triggering actor fails npm packing before candidate work', async () => {
  const { jobs } = await loadWorkflow();
  const github = {
    repository: 'happier-dev/happier', event_name: 'workflow_dispatch', ref: 'refs/heads/dev',
    workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev',
    actor: 'release-admin', triggering_actor: 'different-operator',
  };
  assert.equal(evaluate(jobs.release.if, {}, {}, github), true, 'the approved caller enters the pack job instead of skipping it');
  const [guard] = jobs.release.steps;
  assert.equal(evaluate(guard.if, {}, {}, github), true);
  assert.equal(evaluate(guard.if, {}, {}, { ...github, triggering_actor: github.actor }), false);
  assert.equal(spawnSync('bash', ['-e', '-c', guard.run], { encoding: 'utf8' }).status, 1);
});

test('every OIDC publish job refuses a different triggering actor before any other step', async () => {
  const { jobs } = await loadWorkflow();
  const [packGuard] = jobs.release.steps;
  const publishers = Object.entries(jobs).filter(([, job]) => job.permissions?.['id-token'] === 'write');
  assert.ok(publishers.length > 0);
  for (const [name, job] of publishers) {
    const [first] = job.steps;
    assert.equal(first.if, packGuard.if, `${name} must start with the triggering-actor refusal`);
    assert.equal(spawnSync('bash', ['-e', '-c', first.run], { encoding: 'utf8' }).status, 1, `${name} refusal fails`);
  }
});

test('every npm credential-bearing job executes workflow-SHA control and only publishes opaque tarballs', async () => {
  const workflow = await loadWorkflow();

  for (const [jobName, packageKey] of [
    ['publish-cli', 'cli'],
    ['publish-stack', 'stack'],
    ['publish-server-runner', 'server'],
  ]) {
    const job = workflow.jobs?.[jobName];
    assert.ok(job, jobName);
    assert.equal(job.environment, 'release-shared', `${jobName} environment`);
    assert.equal(job.permissions?.['id-token'], 'write', `${jobName} provenance permission`);
    assertTrustedControlCheckout(job, jobName);
    const setupNode = job.steps.find((step) => step.name === 'Setup Node (npm publish)');
    assert.ok(setupNode, `${jobName} sets up Node`);

    const source = JSON.stringify(job);
    assert.match(source, /scripts\/pipeline\/npm\/publish-tarball\.mjs/);
    assert.doesNotMatch(source, /scripts\/pipeline\/run\.mjs|install-yarn-dependencies|npm-release/);
    assert.match(source, new RegExp(`npm-pack-${packageKey}-.*inputs\\.authorized_sha.*inputs\\.${packageKey === 'server' ? 'server_version' : `${packageKey}_version`}`));
    const download = job.steps.find((step) => step.uses === 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093');
    assert.equal(download?.with?.path, `dist/release-assets/${packageKey}`);
  }
});

test('npm pack artifacts are source-and-version-bound and shell scripts receive inputs through env', async () => {
  const workflow = await loadWorkflow();
  const candidate = workflow.jobs?.release;

  for (const [label, packageKey, versionOutput] of [
    ['Upload npm pack artifact (cli)', 'cli', 'cli_version'],
    ['Upload npm pack artifact (stack)', 'stack', 'stack_version'],
    ['Upload npm pack artifact (server runner)', 'server', 'server_version'],
  ]) {
    const step = candidate.steps.find((entry) => entry.name === label);
    assert.ok(step, label);
    assert.equal(
      step.with?.name,
      `npm-pack-${packageKey}-\${{ inputs.authorized_sha }}-\${{ inputs.${versionOutput} }}`,
    );
  }

  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (typeof step.run !== 'string') continue;
      assert.doesNotMatch(step.run, /\$\{\{\s*inputs\./, `${jobName}/${step.name} interpolates an input into shell`);
    }
  }
});

test('F5 npm rejects a tag or version that differs from the admitted immutable candidate', async () => {
  const { admitNpmRelease } = await import('../pipeline/release/admit-release.mjs');
  const sourceSha = 'a'.repeat(40);
  const request = {
    repository: 'happier-dev/happier', environment: 'dev', sourceSha,
    versions: { cli: '0.2.21-dev.4' }, tag: 'dev',
  };
  // The HTTP resolver is the external immutable Release boundary.
  const calls = [];
  const resolveCandidate = async (input) => {
    calls.push(input);
    return input.version === '0.2.21-dev.4' ? { version: input.version, sourceSha, tag: 'cli-v0.2.21-dev.4' } : null;
  };
  await assert.rejects(admitNpmRelease({ ...request, tag: 'latest' }, { resolveCandidate }), /dist-tag/u);
  assert.equal(calls.length, 0);
  await assert.rejects(admitNpmRelease({ ...request, versions: { cli: '0.2.21-dev.5' } }, { resolveCandidate }), /immutable/u);
  const admitted = await admitNpmRelease(request, { resolveCandidate });
  assert.equal(admitted.versions.cli, '0.2.21-dev.4');
  assert.equal(admitted.tag, 'dev');
  assert.equal(calls.at(-1).sourceSha, sourceSha);
});

test('npm publication authenticates only through trusted publishing, never a long-lived token', async () => {
  const { readdir } = await import('node:fs/promises');
  const dir = new URL('../../.github/workflows/', import.meta.url);
  for (const name of await readdir(dir)) {
    if (!/\.ya?ml$/.test(name)) continue;
    const workflow = YAML.parse(await readFile(new URL(name, dir), 'utf8'));
    assert.doesNotMatch(JSON.stringify(workflow), /secrets\.NPM_TOKEN|NODE_AUTH_TOKEN/, `${name} injects an npm token`);
  }
  const publishJobs = Object.entries((await loadWorkflow()).jobs ?? {}).filter(([id]) => id.startsWith('publish'));
  assert.ok(publishJobs.length > 0);
  for (const [id, job] of publishJobs) {
    assert.equal(job.permissions?.['id-token'], 'write', `${id} needs OIDC`);
    // setup-node's registry-url exports a placeholder NODE_AUTH_TOKEN that the publisher would treat as a token.
    for (const step of job.steps ?? []) assert.equal(step.with?.['registry-url'], undefined, `${id}: ${step.name ?? step.uses}`);
  }
});
