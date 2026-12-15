import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const ci = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));

test('every workflow change selects the CI release contracts lane', () => {
  assert.ok(ci.on.push);
  assert.ok(ci.on.pull_request);
  assert.equal(ci.on.push.paths, undefined);
  assert.equal(ci.on.pull_request.paths, undefined);
  const filter = ci.jobs.ci_plan.steps.find(step => step.id === 'changes');
  assert.ok(parse(filter.with.filters).release_contracts.includes('.github/**'));
  const job = ci.jobs['release-contracts'];
  const admitted = Function('inputs', 'needs', `return (${job.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`);
  assert.equal(admitted({}, { ci_plan: { outputs: { run_release_contracts: 'true' } } }), true);
  assert.ok(job.steps.some(step => step.run?.includes('test:release:contracts')));
});
