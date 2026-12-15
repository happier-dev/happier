import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('production UI deployment uses the production server URL', () => {
  const { jobs } = workflow('deploy');
  const step = Object.values(jobs).flatMap((job) => job.steps ?? []).find((step) => step.env?.DOKPLOY_UI_SERVER_URL);
  assert.equal(step.env.DOKPLOY_UI_SERVER_URL,
    "${{ vars[format('HAPPIER_{0}_SERVER_URL', inputs.environment == 'production' && 'PRODUCTION' || 'PREVIEW')] }}");
});
