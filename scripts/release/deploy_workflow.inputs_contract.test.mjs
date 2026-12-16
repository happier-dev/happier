import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
  return { raw, parsed: parse(raw) };
}

test('deploy workflow only redeploys server and UI images', async () => {
  const { parsed, raw } = await loadWorkflow('deploy.yml');
  assert.equal(parsed?.on?.push, undefined, 'deploy.yml accepts an explicit deploy request');
  const inputs = parsed?.on?.workflow_dispatch?.inputs ?? {};

  const component = inputs?.component;
  assert.equal(component?.type, 'choice');
  assert.ok(Array.isArray(component?.options), 'deploy.yml inputs.component.options must be an array');

  assert.deepEqual(component.options, ['ui', 'server']);

  // Ensure confirmation phrases cannot be used to force a cli deploy.
  assert.doesNotMatch(raw, /deploy production cli/);
  assert.doesNotMatch(raw, /deploy preview cli/);
});

test('deploy workflow trusted-ref guard admits intended deployment refs and events only', async () => {
  const { parsed } = await loadWorkflow('deploy.yml');
  const guard = parsed.jobs?.trusted_ref_guard?.steps?.find((step) => step.name === 'Admit trusted workflow control ref');
  assert.ok(guard?.run, 'deploy.yml should keep deployment ref admission in trusted_ref_guard');
  const manualGuard = parsed.jobs?.deploy?.steps?.find((step) => step.name === 'Enforce trusted refs for manual dispatch');
  assert.ok(manualGuard?.run, 'deploy.yml should retain defense-in-depth for manual dispatch refs');

  const repository = 'happier-dev/happier';
  const execute = ({ ref, event }) => spawnSync('/bin/bash', ['-c', guard.run], {
    cwd: repoRoot,
    env: {
      ...process.env,
      CALLER_REPOSITORY: repository,
      WORKFLOW_REPOSITORY: repository,
      WORKFLOW_REF: `${repository}/.github/workflows/deploy.yml@${ref}`,
      WORKFLOW_FILE: 'deploy.yml',
      EVENT_NAME: event,
    },
    encoding: 'utf8',
  });

  const canonicalDeployRefs = ['preview', 'production'].flatMap((environment) =>
    ['ui', 'server'].map((component) => `refs/heads/deploy/${environment}/${component}`),
  );
  for (const input of [
    { ref: 'refs/heads/dev', event: 'workflow_dispatch' },
    { ref: 'refs/heads/preview', event: 'workflow_call' },
    { ref: 'refs/heads/main', event: 'workflow_dispatch' },
    ...canonicalDeployRefs.map((ref, index) => ({
      ref,
      event: ['workflow_dispatch', 'workflow_call'][index % 2],
    })),
  ]) {
    const result = execute(input);
    assert.equal(result.status, 0, `${input.event} ${input.ref} should be admitted: ${result.stderr}`);
  }

  for (const input of [
    { ref: 'refs/heads/deploy/production/server', event: 'push' },
    { ref: 'refs/heads/deploy/production/docs', event: 'workflow_dispatch' },
    { ref: 'refs/heads/deploy/preview/website', event: 'workflow_dispatch' },
    { ref: 'refs/heads/feature/untrusted', event: 'workflow_dispatch' },
    { ref: 'refs/heads/deploy/staging/ui', event: 'workflow_dispatch' },
    { ref: 'refs/heads/deploy/preview', event: 'workflow_dispatch' },
    { ref: 'refs/heads/deploy/preview/', event: 'workflow_dispatch' },
    { ref: 'refs/heads/deploy/preview/not-a-component', event: 'workflow_dispatch' },
    { ref: 'refs/heads/deploy/production/evil/nested', event: 'workflow_dispatch' },
    { ref: 'refs/pull/123/merge', event: 'pull_request' },
    { ref: 'refs/heads/deploy/preview/ui', event: 'pull_request' },
  ]) {
    const result = execute(input);
    assert.notEqual(result.status, 0, `${input.event} ${input.ref} must fail closed`);
  }

  const executeManualGuard = ({ refName, event = 'workflow_dispatch' }) => spawnSync('/bin/bash', ['-c', manualGuard.run], {
    cwd: repoRoot,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: event,
      GITHUB_REF_NAME: refName,
    },
    encoding: 'utf8',
  });
  for (const environment of ['preview', 'production']) {
    for (const component of ['ui', 'server']) {
      const refName = `deploy/${environment}/${component}`;
      const result = executeManualGuard({ refName });
      assert.equal(result.status, 0, `${refName} should pass manual-dispatch defense-in-depth: ${result.stderr}`);
    }
  }
  for (const refName of [
    'deploy/production/docs',
    'deploy/preview/website',
    'deploy/preview/not-a-component',
    'deploy/production/evil/nested',
    'deploy/staging/ui',
    'deploy/preview',
  ]) {
    const result = executeManualGuard({ refName });
    assert.notEqual(result.status, 0, `${refName} must fail manual-dispatch defense-in-depth`);
  }
});

test('deploy images requires successful control and actor admission', async () => {
  const { parsed } = await loadWorkflow('deploy.yml');
  for (const [actor, ref, expected] of [['success', 'success', true], ['skipped', 'success', false],
    ['failure', 'success', false], ['success', 'failure', false]]) {
    assert.equal(evaluate(parsed.jobs.deploy.if, {}, {
      release_actor_guard: { result: actor },
      trusted_ref_guard: { result: ref },
    }), expected);
  }
});
