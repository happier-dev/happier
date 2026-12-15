import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { projectReleaseStatus } from '../pipeline/release/project-release-status.mjs';
import { projectHostedReleaseStatus } from '../pipeline/release/run-release-operation.mjs';

const repoRoot = resolve(new URL('../..', import.meta.url).pathname);

function workflow(name) {
  return YAML.parse(readFileSync(resolve(repoRoot, '.github/workflows', name), 'utf8'));
}

function action(name) {
  return YAML.parse(readFileSync(resolve(repoRoot, '.github/actions', name, 'action.yml'), 'utf8'));
}

function needs(job) {
  return Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : [];
}

function evaluate(expression, { inputs = {}, needs = {}, steps = {}, github = {}, jobs = {} } = {}) {
  return Function('inputs', 'needs', 'steps', 'github', 'jobs', 'fromJSON', 'format', 'always', 'cancelled',
    `return ${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')};`)(
    inputs, needs, steps, github, jobs, JSON.parse,
    (template, ...args) => template.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])),
    () => true, () => false,
  );
}

test('one trusted reusable workflow resolves prior release candidates by exact run and fatal digest verification', () => {
  const parsed = workflow('resolve-release-resume.yml');
  assert.ok(parsed.on.workflow_call.inputs.origin_run_id);
  assert.ok(parsed.on.workflow_call.inputs.expected_workflow);
  assert.ok(parsed.on.workflow_call.inputs.expected_channel);
  for (const output of [
    'source_sha',
    'desktop_run_number',
    'desktop_origin_run_id',
    'desktop_artifacts',
    'desktop_finalized_artifacts',
    'cli_version',
    'stack_version',
    'server_version',
    'ui_web_version',
    'cli_requested',
    'stack_requested',
    'server_requested',
    'ui_web_requested',
    'deploy_ui_requested',
    'deploy_server_requested',
    'deploy_website_requested',
    'deploy_docs_requested',
    'docker_requested',
    'npm_requested',
    'deploy_ui_complete',
    'ui_ota_complete',
    'ui_native_ios_complete',
    'ui_native_android_complete',
    'ui_apk_complete',
    'deploy_server_complete',
    'deploy_website_complete',
    'deploy_docs_complete',
    'docker_complete',
    'npm_complete',
  ]) {
    assert.ok(parsed.on.workflow_call.outputs[output], `missing resume output ${output}`);
  }
  const resolveJob = parsed.jobs.resolve;
  assert.equal(resolveJob['timeout-minutes'], 15);
  assert.equal(resolveJob.permissions.actions, 'read');
  assert.equal(resolveJob.permissions.contents, 'read');
  const resolveStep = resolveJob.steps.find((step) => step.id === 'resolve');
  assert.equal(resolveStep.uses, './.github/actions/resolve-release-resume');
  for (const input of ['origin_run_id', 'expected_workflow', 'expected_channel', 'expected_source_sha', 'expected_operation_id', 'status_artifact_name']) {
    assert.equal(resolveStep.with[input], `\${{ inputs.${input} }}`);
  }
  const resolver = action('resolve-release-resume');
  assert.equal(resolver.outputs.desktop_origin_run_id.value, '${{ (steps.resume.outputs.desktop_origin_run_id || steps.empty.outputs.desktop_origin_run_id) }}');
  const source = resolver.runs.steps.map((step) => step.run ?? '').join('\n');
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode inspect/);
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode download/);
  assert.match(source, /--artifact-id "\$STATUS_ARTIFACT_ID"/);
  assert.match(source, /--artifact-digest "\$EXPECTED_DIGEST"/);
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode resolve/);
  assert.equal((source.match(/\/jobs\?filter=latest&per_page=50/g) ?? []).length, 1, 'one canonical origin retrieval owns nested completion evidence');
  assert.match(source, /--jobs-json "\$RUNNER_TEMP\/resume-jobs.json"/);
  const resolverStep = resolver.runs.steps.find((step) => /--mode resolve/.test(step.run ?? ''));
  // The resolver reads public releases and tags to recover legacy published candidates.
  assert.equal(resolverStep?.env?.GH_TOKEN, '${{ github.token }}', 'resolve step can call the GitHub API');
  // GitHub's run listing endpoints returned transient HTTP 502s three times on 2026-11-17.
  assert.match(source, /gh_api_paginate_retry\(\) \{[\s\S]*for attempt in 1 2 3/, 'origin retrieval retries transient GitHub API failures');
  assert.match(source, /gh_api_paginate_retry "repos\/\$\{GH_REPO\}\/actions\/runs\/\$\{ORIGIN_RUN_ID\}\/jobs\?filter=latest&per_page=50" "\$RUNNER_TEMP\/resume-jobs.json"/);
  assert.match(source, /gh_api_paginate_retry "repos\/\$\{GH_REPO\}\/actions\/runs\/\$\{ORIGIN_RUN_ID\}\/artifacts\?per_page=100" "\$RUNNER_TEMP\/resume-artifacts.json"/);

});
