import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { projectReleaseStatus, renderReleaseStatusMarkdown } from '../pipeline/release/project-release-status.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));

test('dev desktop shortage remains visible without blocking an otherwise delivered release', () => {
  const env = {
    RELEASE_RUN: '48995854441', RELEASE_RUN_URL: 'https://github.com/happier-dev/happier/actions/runs/48995854441',
    RELEASE_RUN_NAME: 'RELEASE', RELEASE_CHANNEL: 'dev', SOURCE_SHA: 'a'.repeat(40),
    CANDIDATE_RESULT: 'success', IMMUTABLE_VERIFICATION_RESULT: 'success', RELEASE_VERIFY_RESULT: 'success',
    REQUEST_UI_MOBILE: 'true', MOBILE_RESULT: 'success', REQUEST_UI_DESKTOP: 'true',
  };
  for (const result of ['skipped', 'failure', 'cancelled', 'pending', 'success']) {
    const status = projectReleaseStatus('standard', { ...env, DESKTOP_RESULT: result });
    const desktop = status.surfaces.find(({ id }) => id === 'ui_desktop');
    assert.equal(status.terminal, 'published', result);
    assert.equal(desktop.requested, true);
    assert.equal(desktop.required, false);
    assert.equal(desktop.state, result === 'success' ? 'published' : ['failure', 'cancelled'].includes(result) ? 'failed' : 'partial');
    assert.match(JSON.stringify(desktop.recoveryHint), /rerun/i);
    const markdown = renderReleaseStatusMarkdown(status, 'standard');
    assert.match(markdown, /ui_desktop/);
    if (result !== 'success') assert.match(markdown, /not delivered \(optional\).*Rerun/);
    const failedRequired = projectReleaseStatus('standard', { ...env, DESKTOP_RESULT: result, IMMUTABLE_VERIFICATION_RESULT: 'failure' });
    assert.equal(failedRequired.terminal, 'failed');
  }
  const resumed = projectReleaseStatus('standard', { ...env, DESKTOP_RESULT: 'skipped', UI_DESKTOP_RESUME_COMPLETE: 'true' });
  assert.equal(resumed.surfaces.find(({ id }) => id === 'ui_desktop').state, 'published');
});

test('dev desktop dispatch is independent and retains exact-source and CLI verification gates', (t) => {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: 'success', outputs: {} }]));
  const plan = { deploy_ui_desktop_mode: 'none', publish_cli_binaries_needed: 'true', source_sha: 'a'.repeat(40) };
  Object.assign(needs.plan.outputs, plan, { value: JSON.stringify(plan) });
  needs.verify_candidates.outputs.cli_verified = 'true';
  needs.publish_cli_binaries.outputs.version = '0.3.0-dev.42';
  const inputs = { environment: 'dev', dry_run: false, shared_desktop_prepared: false };
  needs.publish_ui_desktop.result = 'skipped';
  needs.finalize_ui.result = 'skipped';
  assert.equal(evaluate(workflow.jobs.release_verify.if.replaceAll('needs.*.result', 'Object.values(needs).map(job => job.result)'), inputs, needs), true);
  const job = workflow.jobs.publish_ui_desktop;
  assert.equal(evaluate(job.if, inputs, needs), true);
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  assert.equal(job.uses, undefined, 'desktop runs outside the containing release');
  const dispatch = job.steps.find(step => step.run?.includes('gh workflow run build-tauri.yml'));
  assert.equal(evaluate(dispatch.env.SOURCE_SHA, inputs, needs), plan.source_sha);
  const requiredJobs = Object.fromEntries(workflow.jobs.release_verify.needs.map(id => [id, needs[id]]));
  const verify = workflow.jobs.release_verify.if.replaceAll('needs.*.result', 'Object.values(needs).map(job => job.result)');
  needs.publish_ui_desktop.result = 'failure';
  assert.equal(evaluate(verify, inputs, requiredJobs), true, 'dev desktop dispatch failure cannot veto required verification');
  needs.verify_release_candidates.result = 'failure';
  assert.equal(evaluate(verify, inputs, requiredJobs), false, 'required verification still fails closed');
  needs.verify_release_candidates.result = 'success';
  assert.equal(dispatch['continue-on-error'], true, 'the optional dispatch step cannot fail the containing release');
  const scratch = mkdtempSync(join(tmpdir(), 'desktop-dispatch-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  writeFileSync(join(scratch, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$CAPTURE"\n');
  chmodSync(join(scratch, 'gh'), 0o755);
  const child = spawnSync('bash', ['-c', dispatch.run], { encoding: 'utf8', env: {
    ...process.env, PATH: `${scratch}:${process.env.PATH}`, CAPTURE: join(scratch, 'args'),
    SOURCE_SHA: evaluate(dispatch.env.SOURCE_SHA, inputs, needs), CLI_VERSION: evaluate(dispatch.env.CLI_VERSION, inputs, needs), RELEASE_MESSAGE: 'Candidate notes',
    GITHUB_REPOSITORY: 'happier-dev/happier', GITHUB_REF_NAME: 'dev', GITHUB_STEP_SUMMARY: join(scratch, 'summary'),
  } });
  assert.equal(child.status, 0, child.stderr);
  const args = readFileSync(join(scratch, 'args'), 'utf8').trim().split('\n');
  for (const arg of ['build-tauri.yml', `source_ref=${plan.source_sha}`, 'candidate_cli_version=0.3.0-dev.42', 'publish_release=true', 'release_message=Candidate notes']) assert.ok(args.includes(arg), arg);
  const entry = parse(readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const devNeeds = { release_preflight: { result: 'skipped' }, plan_production: { result: 'skipped', outputs: {} } };
  assert.equal(evaluate(entry.jobs.prepare_desktop_production.if, inputs, devNeeds), false);
  const desktopResult = Object.values(workflow.jobs).flatMap(job => job.steps ?? []).find(step => step.env?.DESKTOP_RESULT)?.env.DESKTOP_RESULT;
  needs.publish_ui_desktop.result = 'success';
  assert.equal(job.outputs.dispatch_result, '${{ steps.' + dispatch.id + '.outcome }}');
  needs.publish_ui_desktop.outputs.dispatch_result = 'success';
  assert.equal(evaluate(desktopResult, inputs, needs), 'pending', 'dispatch acceptance cannot claim delivery');
  needs.publish_ui_desktop.outputs.dispatch_result = 'failure';
  assert.equal(evaluate(desktopResult, inputs, needs), 'failure', 'tolerated dispatch failure remains visible');
  delete needs.publish_ui_desktop.outputs.dispatch_result;
  needs.publish_ui_desktop.result = 'skipped';
  assert.equal(evaluate(desktopResult, inputs, needs), 'skipped', 'unattempted dispatch keeps its job result');
  needs.publish_ui_desktop.result = 'success';
  const desktopEvidence = Object.values(workflow.jobs).flatMap(job => job.steps ?? []).find(step => step.env?.DESKTOP_PROMOTED)?.env.DESKTOP_PROMOTED;
  if (desktopEvidence) assert.equal(evaluate(desktopEvidence, inputs, needs), false, 'dispatch acceptance cannot claim promotion evidence');
  needs.verify_candidates.outputs.cli_verified = 'false';
  assert.equal(evaluate(job.if, inputs, needs), false);
  needs.verify_candidates.outputs.cli_verified = 'true';
  plan.resume_ui_desktop_complete = 'true';
  Object.assign(needs.plan.outputs, plan, { value: JSON.stringify(plan) });
  assert.equal(evaluate(job.if, inputs, needs), false, 'completed desktop is not dispatched again');
  plan.resume_ui_desktop_complete = 'false';
  Object.assign(needs.plan.outputs, plan, { value: JSON.stringify(plan) });
  inputs.environment = 'production';
  assert.equal(evaluate(job.if, inputs, needs), false);
  inputs.environment = 'dev'; inputs.dry_run = true;
  assert.equal(evaluate(job.if, inputs, needs), false);
});
