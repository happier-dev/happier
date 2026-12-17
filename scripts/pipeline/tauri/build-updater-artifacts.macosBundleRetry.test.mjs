import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

test('macOS bundle-only retries once on hdiutil create resource busy', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tauri-dmg-retry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const harness = join(root, 'pipeline.mjs');
  writeFileSync(harness, `
    import { fileURLToPath } from 'node:url';
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    process.argv[1] = fileURLToPath(${JSON.stringify(new URL('./build-updater-artifacts.mjs', import.meta.url).href)});
    await import(${JSON.stringify(new URL('./build-updater-artifacts.mjs', import.meta.url).href)});
  `);
  writeFileSync(join(root, 'xcrun'), '#!/bin/sh\nprintf "%s\\n" "$RUNNER_TEMP/yarn"\n', { mode: 0o700 });
  writeFileSync(join(root, 'yarn'), `#!/bin/sh
if [ "$1" = '--version' ]; then echo 1.22.22; exit; fi
if [ "$1 $2" != 'tauri bundle' ]; then exit 2; fi
if [ ! -f "$RUNNER_TEMP/attempts" ] || [ "$FAIL_EACH_ATTEMPT" = '1' ]; then
  echo failed >> "$RUNNER_TEMP/attempts"
  echo "$DMG_FAILURE" >&2
  exit 1
fi
echo bundled >> "$RUNNER_TEMP/attempts"
`, { mode: 0o700 });

  for (const [failure, persistent, expected] of [
    ['hdiutil: create failed - Resource busy', false, ['failed', 'bundled']],
    ['hdiutil: create failed - Resource busy', true, ['failed', 'failed']],
    ['hdiutil: create failed - Permission denied', false, ['failed']],
  ]) {
    rmSync(join(root, 'attempts'), { force: true });
    const result = spawnSync(process.execPath, [harness, '--environment', 'production', '--ui-dir', root, '--bundle-only'], {
      env: { ...process.env, RUNNER_TEMP: root, PATH: root + delimiter + process.env.PATH,
        TAURI_SIGNING_PRIVATE_KEY: 'test-key', DMG_FAILURE: failure, FAIL_EACH_ATTEMPT: persistent ? '1' : '0' },
      encoding: 'utf8',
    });
    assert.equal(result.status, expected.includes('bundled') ? 0 : 1, result.stderr);
    assert.deepEqual(readFileSync(join(root, 'attempts'), 'utf8').trim().split('\n'), expected);
    assert.ok(result.stderr.includes(failure));
  }
});
