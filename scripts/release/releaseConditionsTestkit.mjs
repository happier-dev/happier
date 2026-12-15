import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

// Like the existing workflow contracts, evaluate only the expressions these jobs use.
export function evaluate(expression, inputs, needs, github = {}, steps = {}, vars = {}, matrix = {}, secrets = {}) {
  return Function('inputs', 'needs', 'always', 'cancelled', 'github', 'contains', 'fromJSON', 'format', 'startsWith', 'steps', 'vars', 'matrix', 'secrets', `return (${expression.replaceAll('needs.*.result', 'Object.values(needs).map(job => job.result)').replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(inputs, needs, () => true, () => false, github, (list, value) => list.includes(value), JSON.parse, (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, index) => values[Number(index)]), (value, prefix) => value.startsWith(prefix), steps, vars, matrix, secrets);
}

// Exercise the planner's real dev request composition and Actions output projection.
export function createAdmittedDevPlan() {
  const planner = parse(readFileSync(new URL('../../.github/workflows/release-channel-plan.yml', import.meta.url), 'utf8')).jobs.plan;
  const compose = planner.steps.find(step => step.id === 'request');
  const scratch = mkdtempSync(join(tmpdir(), 'release-dev-plan-'));
  try {
    const output = join(scratch, 'outputs');
    const result = spawnSync('bash', ['-c', compose.run], { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', env: {
      ...process.env,
      REQUEST_JSON: JSON.stringify({ deploy_targets: 'ui,server,website,docs', ui_expo_action: 'full', desktop_mode: 'build_and_publish', force_deploy: true }),
      ADMISSION_JSON: JSON.stringify({ source_sha: 'a'.repeat(40), head_sha: 'a'.repeat(40), release_message: 'Automated dev release.' }),
      RELEASE_ENVIRONMENT: 'dev', GITHUB_OUTPUT: output,
    } });
    assert.equal(result.status, 0, result.stderr);
    const steps = {};
    for (const [, id, key] of JSON.stringify(planner).matchAll(/steps\.([\w]+)\.outputs\.([\w]+)/g)) (steps[id] ??= { outputs: {} }).outputs[key] = '';
    steps.request.outputs.request_json = readFileSync(output, 'utf8').trim().slice('request_json='.length);
    steps.planning_source.outputs.source_sha = 'a'.repeat(40);
    return Object.fromEntries(Object.entries(planner.outputs).map(([key, expression]) => [key, String(evaluate(expression, { environment: 'dev' }, {}, {}, steps, { HOMEBREW_TAP_REPO_NAME: 'configured-tap' }) ?? '')]));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
