import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';

test('release output redaction masks whole secrets across arbitrary chunks while keeping diagnostics', async () => {
  const { createReleaseOutputRedactor } = await import('./release-output-redaction.mjs');
  const input = Buffer.from('ok🔐: long+credential; short credential; tail\nline; ok😀');
  for (const chunks of [
    [input],
    Array.from(input, (_, i) => input.subarray(i, i + 1)),
  ]) {
    const source = Readable.from(chunks).pipe(createReleaseOutputRedactor([
      'long', 'long+credential', 'credential', 'tail\nline', '🔐', '',
    ]));
    const output = [];
    for await (const chunk of source) output.push(chunk);
    assert.equal(Buffer.concat(output).toString(), 'ok[REDACTED]: [REDACTED]; short [REDACTED]; [REDACTED]; ok😀');
  }
});
