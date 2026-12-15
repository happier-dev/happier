import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

test('historical TestFlight recovery keeps the existing exact-build dispatch without build or publishing permissions', () => {
  const { jobs, on } = parse(readFileSync(new URL('../../.github/workflows/build-ui-mobile-local.yml', import.meta.url), 'utf8'));
  const { inputs } = on.workflow_dispatch;
  assert.deepEqual(inputs.action.options, ['retry_testflight_distribution']);
  assert.ok(inputs.retry_testflight_eas_build_id && inputs.retry_testflight_build_number && inputs.retry_testflight_app_version);
  const retry = jobs.retry_testflight_distribution;
  assert.deepEqual(retry.permissions, { contents: 'read' });
  assert.equal(retry['runs-on'], 'ubuntu-24.04');
  const resolvedBuild = retry.steps.find(({ name }) => name === 'Checkout exact candidate source for EAS build lookup');
  assert.equal(resolvedBuild.with['persist-credentials'], false);
  assert.match(retry.steps.at(-1).run, /scripts\/pipeline\/expo\/testflight-distribute\.mjs/);
});
