import test from 'node:test';
import assert from 'node:assert/strict';
import { createSelfUpdateHarness } from './testkit/self_update_testkit.mjs';

test('hstack self update prints a concise failure message without stack trace noise', (t) => {
  const harness = createSelfUpdateHarness(t, {
    prefix: 'hstack-self-update-fail-',
    installExitCode: 42,
    installStderr: 'fake install failure\n',
  });
  const res = harness.runSelfCommand(['update', '--json']);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /\[self\] failed: npm install exited with status 42/i);
  assert.doesNotMatch(res.stderr, /\n\s*at\s+/i);
});

test('hstack self update fails when npm install is interrupted', { skip: process.platform === 'win32' }, (t) => {
  const harness = createSelfUpdateHarness(t, { prefix: 'hstack-self-update-interrupted-' });
  // An explicit version has no fallback to the local checkout.
  const res = harness.runSelfCommand(['update', '--to=1.2.3', '--json'], {
    extraEnv: { NPM_INSTALL_SIGNAL: 'SIGTERM' },
  });
  assert.equal(res.stdout.trim(), '');
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /\[self\] failed: npm install was stopped by SIGTERM/i);
});
