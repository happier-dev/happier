import assert from 'node:assert/strict';
import test from 'node:test';

import { planIntegrationSuites, runSuites } from './runIntegrationSuites.mjs';

const named = { configs: ['large.config.ts', 'small.config.ts'], scripts: ['test:devices'] };
const commands = suites => suites.map(({ args }) => args.join(' '));

test('without parts every suite runs whole', () => {
  assert.deepEqual(commands(planIntegrationSuites(named)), ['run --config large.config.ts', 'run --config small.config.ts', 'run test:devices']);
});

test('the parts share the first suite, and the others run on the first part only', () => {
  assert.deepEqual(commands(planIntegrationSuites({ ...named, part: 1, parts: 8 })),
    ['run --config large.config.ts --shard=1/8', 'run --config small.config.ts', 'run test:devices']);
  assert.deepEqual(commands(planIntegrationSuites({ ...named, part: 8, parts: 8 })), ['run --config large.config.ts --shard=8/8']);
});

test('a red suite, a stopped one and one that cannot start leave the others running and are all named', async () => {
  const ran = [];
  const red = await runSuites(['red', 'stopped', 'absent', 'green'].map(name => ({ name })), async ({ name }) => {
    ran.push(name);
    if (name === 'absent') throw new Error('not found');
    return { red: { code: 7 }, stopped: { code: null, signal: 'SIGKILL' }, green: { code: 0 } }[name];
  });
  assert.deepEqual(ran, ['red', 'stopped', 'absent', 'green']);
  assert.deepEqual(red, ['red (exit 7)', 'stopped (SIGKILL)', 'absent (not found)']);
});
