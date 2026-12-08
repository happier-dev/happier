import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { journeys, readJourneyDefinition } from './journeys/registry.mjs';
import { runSuite } from './suite.mjs';

async function load(flow) {
  await assert.rejects(runSuite(['--suite', 'requests,bytes', '--flow', flow]), /Provide a browser/);
  return readJourneyDefinition(flow);
}

function ready(step, rows) {
  const document = {
    querySelector: selector => rows[selector] ?? null,
    querySelectorAll: selector => rows[selector] ?? [],
  };
  return runInNewContext(step.args[2], { document });
}

test('Connected Accounts census recognizes a populated desktop index without a search field', () => {
  const { readiness } = journeys.connectedAccounts.browser;
  const alternatives = readiness.split(', ');
  assert.ok(alternatives.includes('[data-testid^="connected-services-account:"]'));
  assert.ok(alternatives.includes('[data-testid="connected-services-first-run"]'));
  assert.ok(alternatives.includes('[data-testid="connected-services-empty"]'));
});

test('D05 revoke requires the selected grant to disappear from a loaded sharing editor', async () => {
  await load('D05');
  const { steps } = await load('D05-revoke');
  const grant = '[data-testid="machine-share-grant-REPLACE_WITH_PRINCIPAL_KEY"]:not([data-testid="machine-share-editor:list:measure"] *)';
  const candidate = '[data-testid="machine-share-add:REPLACE_WITH_PRINCIPAL_KEY"]:not([data-testid="machine-share-editor:list:measure"] *)';
  const final = steps.at(-1);
  assert.equal(ready(final, {}), false);
  assert.equal(ready(final, { [candidate]: {}, [grant]: {} }), false);
  assert.equal(ready(final, { [candidate]: {} }), true);
});

test('D05 acts on sharing controls outside the hidden measurement list', async () => {
  for (const flow of ['D05', 'D05-revoke']) {
    const { steps } = await load(flow);
    const interactions = steps.filter(step => ['click', 'focus'].includes(step.args?.[0]) && step.args[1].includes('machine-share-'));
    assert.ok(interactions.length > 0);
    for (const interaction of interactions) {
      assert.match(interaction.args[1], /:not\(\[data-testid="machine-share-editor:list:measure"\] \*\)$/);
    }
  }
});

test('D06 waits for the expected version in the serving receipt', async () => {
  const { steps } = await load('D06');
  const version = '[data-testid="project-deployments.environment.serving.cells.version"]';
  const final = steps.at(-1);
  assert.equal(ready(final, {}), false);
  assert.equal(ready(final, { [version]: { textContent: 'Version 8243fed' } }), false);
  assert.equal(ready(final, { [version]: { textContent: 'Version REPLACE_WITH_DISPLAYED_HEAD' } }), true);
});

test('D07 selects a unique new restore point and waits for a successful restore', async () => {
  const { steps } = await load('D07');
  const choices = '[data-testid^="project-deployments.restore.choice."]';
  const unique = steps.find(step => step.args?.[2]?.includes('querySelectorAll'));
  assert.equal(ready(unique, {}), false);
  assert.equal(ready(unique, { [choices]: [{}, {}] }), false);
  assert.equal(ready(unique, { [choices]: [{}] }), true);
  assert.deepEqual(steps.at(-1).args, ['wait', '[data-testid="project-deployments.restore.result.restored"]']);
});

test('D08 recovery requires the selected notice to report recovery', async () => {
  await load('D08');
  const { steps } = await load('D08-recovery');
  const header = '[data-testid="inbox.notice.header"]';
  const final = steps.at(-1);
  assert.equal(ready(final, {}), false);
  assert.equal(ready(final, { [header]: { textContent: 'Worker stopped' } }), false);
  assert.equal(ready(final, { [header]: { textContent: 'REPLACE_WITH_RECOVERED_TITLE' } }), true);
});
