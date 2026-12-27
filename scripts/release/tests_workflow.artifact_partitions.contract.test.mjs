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
  const cliBuilds = job.steps.filter((step) => step.if === "matrix.part == 'cli'" && /\bbuild:prepared\b/u.test(step.run ?? ''));
  assert.deepEqual(cliBuilds.map(({ run }) => run), ['pnpm --filter @happier-dev/cli run build:prepared']);
  assert.ok(job.steps.some((step) => step.with?.name === 'perf-web-boot-weight' && step.if === "matrix.part == 'web'"));
});
