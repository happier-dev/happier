import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';

const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));

test('Gate waits for every independent artifact and compiler partition', () => {
  const job = workflow.jobs['gate-build-artifacts'];
  assert.equal(job.strategy?.['fail-fast'], false);
  assert.ok(workflow.jobs.gate.needs.includes('gate-build-artifacts'));
  assert.ok(job.needs.includes('gate-prepare'));

  const expected = {
    cli: [/--compiler-partition=cli\b/, /verify:native/, /probeCliDistRuntimeImport/],
    'host-rest': [/--compiler-partition=host-rest\b/],
    'public-packages': [/turbo run api:finite/, /@happier-dev\/channels-protocol run build/],
    server: [/run build:runtime/],
    stack: [/self_host_binary_smoke.integration.test.mjs/],
    web: [/build-ui-web-bundle.mjs/, /web-boot-weight.mjs/],
  };
  assert.deepEqual(new Set(job.strategy.matrix.include.map(({ part }) => part)), new Set(Object.keys(expected)));
  for (const [part, commands] of Object.entries(expected)) {
    const run = job.steps.filter((step) => step.if === `matrix.part == '${part}'`).map((step) => step.run).join('\n');
    for (const command of commands) assert.match(run, command, part);
  }
  const cliBuilds = job.steps.filter((step) => /\bbuild:prepared\b/u.test(step.run ?? ''));
  assert.deepEqual(cliBuilds.map(({ run }) => run), ['pnpm --filter @happier-dev/cli run build:prepared']);
  assert.ok(job.steps.some((step) => step.with?.name === 'perf-web-boot-weight' && step.if === "matrix.part == 'web'"));
});

test('A failed CLI type check keeps the job failed and still allows build evidence', () => {
  const { steps } = workflow.jobs['gate-build-artifacts'];
  const typecheck = steps.find((step) => /--compiler-partition=cli\b/u.test(step.run ?? ''));
  const omitFsl = steps.find((step) => step.uses === './.github/actions/omit-fsl-workspaces');
  const build = steps.find((step) => /\bbuild:prepared\b/u.test(step.run ?? ''));
  assert.ok(steps.indexOf(typecheck) < steps.indexOf(omitFsl) && steps.indexOf(omitFsl) < steps.indexOf(build));
  assert.ok(!typecheck['continue-on-error']);

  function admitted(step, { part = 'cli', check, omission, cancelled = false, success = false }) {
    const expression = step.if.replace(/^\$\{\{\s*|\s*\}\}$/gu, '');
    // The runner supplies an implicit success() unless the condition uses a status function.
    if (!/\b(?:success|failure|cancelled|always)\(/u.test(expression) && !success) return false;
    const outcomes = Object.fromEntries(steps.filter(({ id }) => id).map(({ id }) => [id, {
      outcome: id === typecheck.id ? check : id === omitFsl.id ? omission : undefined,
    }]));
    return Boolean(Function('matrix', 'steps', 'success', 'cancelled', `return (${expression});`)(
      { part }, outcomes, () => success, () => cancelled,
    ));
  }

  assert.equal(admitted(omitFsl, { check: 'failure' }), true, 'omit FSL after a failed type check');
  assert.equal(admitted(build, { check: 'failure', omission: 'success' }), true, 'build after successful omission');
  assert.equal(admitted(omitFsl, { check: 'skipped' }), false, 'stop after setup failure');
  assert.equal(admitted(build, { check: 'failure', omission: 'failure' }), false, 'stop after omission failure');
  assert.equal(admitted(omitFsl, { check: 'failure', cancelled: true }), false);
  assert.equal(admitted(build, { check: 'failure', omission: 'success', cancelled: true }), false);
  assert.equal(admitted(omitFsl, { check: 'success', success: true }), true);
  assert.equal(admitted(build, { check: 'success', omission: 'success', success: true }), true);
  assert.equal(admitted(omitFsl, { part: 'web', success: true }), true);
  assert.equal(admitted(omitFsl, { part: 'public-packages', success: true }), true);
  assert.equal(admitted(build, { part: 'web', omission: 'success', success: true }), false);
});
