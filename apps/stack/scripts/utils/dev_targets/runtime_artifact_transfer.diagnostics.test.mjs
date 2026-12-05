// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenSshExecutionError } from '@happier-dev/cli-common/ssh';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { reuseSourceWebPublicationFromTarget } from './runtime_artifact_transfer.mjs';

for (const step of ['pack', 'download', 'upload', 'import']) {
  test(`relay retains ${step} failure beside cleanup failure`, async t => {
    const f = await createTempFixture(t, { prefix: 'relay-diagnostic-' });
    const logs = [];
    const target = name => ({ name, platform: 'posix', repoDir: f.path(`${name}/repo`), cliHomeDir: f.path(name) });
    const failure = new OpenSshExecutionError('command_failed', 'SCP transfer failed: boundary failed Bearer private-token', { status: 23 });
    await assert.rejects(reuseSourceWebPublicationFromTarget({
      sourceTarget: target('nl3'), destinationTarget: target('nl1'), repoDir: f.path('repo'),
      producerStackBaseDir: f.path('producer'), producerStackName: 'producer',
      revision: { revision: 'a'.repeat(40) }, logger: { error: line => logs.push(line) },
    }, {
      runCommand: async (_target, operation) => operation === 'remove' ? { code: 9, err: 'cleanup failed' }
        : operation === step ? { code: 23, err: 'boundary failed Bearer private-token' }
        : { code: 0, out: `HSTACK_SOURCE_WEB_TRANSFER {"ok":${operation !== 'has'}}` },
      transferFile: async ({ direction }) => { if ((direction === 'download' ? 'download' : 'upload') === step) throw failure; },
    }), error => {
      assert.equal(error.code, 'source_web_transfer_failed');
      assert.equal(error.step, step);
      assert.equal(error.exitCode, 23);
      assert.match(error.stderrTail, /boundary failed/);
      assert.doesNotMatch(error.message + error.stderrTail, /private-token/);
      assert.ok(logs.some(line => line.includes('source_web_transfer_failed') && line.includes(step) && line.includes('23')));
      return true;
    });
    assert.ok(logs.some(line => line.includes('cleanup') && line.includes('9')));
  });
}
