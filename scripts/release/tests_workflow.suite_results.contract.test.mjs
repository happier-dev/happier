import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
const workflow = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
test('CI collector retains independent suite outcomes when a sibling suite fails', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'happier-suite-results-'));
  t.after(() => rmSync(scratch, { recursive:true, force:true }));
  const job = workflow.jobs.ci_summary;
  const step = job.steps.find(step => step.name === 'Collect every lane conclusion');
  const needs = Object.fromEntries(job.needs.map(id => [id, {result:'success', outputs:{}}]));
  needs['binary-smoke'].result = 'failure';
  const output = join(scratch, 'output');
  const script = step.run.replace("'./scripts/release/ciSummaryCollector.mjs'", JSON.stringify(new URL('./ciSummaryCollector.mjs', import.meta.url).href));
  const result = spawnSync('bash', ['-c', script], {cwd:scratch, encoding:'utf8', env:{...process.env,
    NEEDS_JSON:JSON.stringify(needs), CI_INPUTS_JSON:JSON.stringify({select_jobs_explicitly:true,run_binary_smoke:true,run_session_continuity:true}),
    SELECT_JOBS_EXPLICITLY:'true', REQUEST_RUN_BINARY_SMOKE:'true', REQUEST_RUN_SESSION_CONTINUITY:'true', GITHUB_OUTPUT:output} });
  assert.equal(result.status, 1, result.stderr);
  const suiteLine = readFileSync(output,'utf8').trim().split('\n').find(line => line.startsWith('suite_results='));
  const suites = JSON.parse(suiteLine.slice('suite_results='.length));
  assert.equal(suites.run_binary_smoke, false);
  assert.equal(suites.run_session_continuity, true);
  assert.equal(workflow.on.workflow_call.outputs.suite_results.value, '${{ jobs.ci_summary.outputs.suite_results }}');
});
