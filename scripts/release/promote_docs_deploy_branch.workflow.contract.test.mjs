import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

test('promote-docs records the deploy branch and publishes the validated artifact directly', async () => {
  const raw = await loadWorkflow('promote-docs.yml');
  assert.match(raw, /node scripts\/pipeline\/github\/promote-deploy-branch\.mjs/);
  assert.match(raw, /deploy_cloudflare:/);
  assert.match(raw, /Download the exact built site/);
  assert.doesNotMatch(raw, /node scripts\/pipeline\/deploy\/trigger-webhooks\.mjs/);
  assert.doesNotMatch(raw, /Wait for deploy workflow/i);
  const workflow = parse(raw);
  const checkout = workflow.jobs.validate_candidate.steps.find((step) => step.name === 'Checkout exact candidate');
  const upload = workflow.jobs.validate_candidate.steps.find((step) => step.name === 'Upload the exact built site');
  const download = workflow.jobs.deploy_cloudflare.steps.find((step) => step.name === 'Download the exact built site');
  assert.equal(checkout.with.ref, '${{ needs.resolve_source.outputs.candidate_sha }}');
  assert.equal(upload.with.name, `docs-out-\${{ inputs.environment }}-${checkout.with.ref}`);
  assert.equal(download.with.name, upload.with.name);
  assert.equal(download.with.path, upload.with.path);
});

// v0.3 receives sources before their generated files, so a deploy to next refreshes them in its own
// checkout. Preview and production keep refusing a candidate whose generated files are stale.
test('only a deploy to next refreshes generated files instead of refusing stale ones', async () => {
  const refreshOnNext = "${{ inputs.environment == 'next' && '1' || '0' }}";
  for (const [name, install] of [['promote-docs.yml', 'Install dependencies'], ['promote-website.yml', 'Install candidate dependencies']]) {
    const { steps } = parse(await loadWorkflow(name)).jobs.validate_candidate;
    assert.equal(steps.find((step) => step.name === install).env.HAPPIER_PROTOCOL_EXPORTS_REFRESH, refreshOnNext, name);
  }
  const { steps } = parse(await loadWorkflow('promote-docs.yml')).jobs.validate_candidate;
  const refresh = steps.findIndex((step) => step.name === 'Refresh the generated reference pages');
  assert.equal(steps[refresh]?.if, "inputs.environment == 'next'");
  assert.equal(steps[refresh].run, 'pnpm --filter docs run generate:reference');
  assert.ok(refresh > steps.findIndex((step) => step.name === 'Install dependencies'));
  assert.ok(refresh < steps.findIndex((step) => step.name === 'Build docs'), 'the content check in the build still judges the refreshed pages');
});

// The website and the docs deploy on their own: a type error in the server, the CLI or the app must not
// stop them. Preview and production still install, and so check, the whole workspace.
test('a deploy to next installs only the packages the website or the docs read', async () => {
  for (const [name, install, scope] of [
    ['promote-website.yml', 'Install candidate dependencies', 'protocol'],
    ['promote-docs.yml', 'Install dependencies', 'protocol,agents,cli-common,plugin-sdk,release-runtime'],
  ]) {
    const { steps } = parse(await loadWorkflow(name)).jobs.validate_candidate;
    assert.equal(steps.find((step) => step.name === install).env.HAPPIER_INSTALL_SCOPE, `\${{ inputs.environment == 'next' && '${scope}' || '' }}`, name);
  }
});
