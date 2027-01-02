import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import YAML from 'yaml';

test('both browser matrices leave time before the job limit and upload the failure report', async () => {
  const { jobs } = YAML.parse(await readFile(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  for (const [id, name] of [['journey-ui', 'Run selected UI E2E'], ['ui-e2e', 'Run UI E2E']]) {
    const job = jobs[id];
    const step = job.steps.find(step => step.name === name);
    const wrapperMs = Number(step.env.HAPPIER_PLAYWRIGHT_WRAPPER_TIMEOUT_MS);
    assert.ok(wrapperMs > 0 && wrapperMs <= (job['timeout-minutes'] - 8) * 60_000, id);
    const upload = job.steps.find(step => step.name === 'Upload UI E2E artifacts (Playwright)');
    assert.match(upload.with.path, /^\.project\/logs\/e2e\/ui-playwright$/m, id);
    assert.equal(upload.with['include-hidden-files'], true, id);
    assert.equal(upload.with['retention-days'], 1, id);
  }
});
