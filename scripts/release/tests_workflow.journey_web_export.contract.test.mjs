import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import YAML from 'yaml';

test('a shared web export is optional for browser shards and independent of other test lanes', async () => {
  const { jobs } = YAML.parse(await readFile(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  const prepare = jobs['journey-web-prepare'];
  const browser = jobs['journey-ui'];
  assert.ok(prepare, 'no job publishes the browser cache');
  assert.equal(prepare['continue-on-error'], true);
  const publish = prepare.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(publish.with['retention-days'], 1);
  assert.equal(publish.with.overwrite, true);
  assert.equal(publish['if'], undefined);
  const download = browser.steps.find(step => step.with?.name === publish.with.name);
  assert.ok(browser.needs.includes('journey-web-prepare'));
  assert.match(browser.if, /!cancelled\(\)/);
  assert.match(browser.if, /needs\.journey-home-prepare\.result == 'success'/);
  assert.equal(download['continue-on-error'], true);
  assert.match(download.if, /needs\.journey-web-prepare\.result == 'success'/);
  const restore = browser.steps.find(step => step.name === "Restore this run's web export");
  assert.equal(restore['continue-on-error'], true);
  assert.match(restore.if, /steps\.download-journey-web\.outcome == 'success'/);
  for (const [id, job] of Object.entries(jobs)) {
    if (id !== 'journey-ui') assert.ok(!job.needs?.includes('journey-web-prepare'), id);
  }
});
