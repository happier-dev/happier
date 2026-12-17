import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  // The trusted finalizer generates Cargo evidence before reaching Tauri.
  const iroh = join(root, 'packages', 'iroh-native');
  mkdirSync(join(iroh, 'scripts'), { recursive: true });
  mkdirSync(join(iroh, 'rust'), { recursive: true });
  copyFileSync(new URL('../../../packages/iroh-native/scripts/generate-native-release-evidence.mjs', import.meta.url),
    join(iroh, 'scripts', 'generate-native-release-evidence.mjs'));
  writeFileSync(join(iroh, 'rust', 'Cargo.lock'), '');
  writeFileSync(join(root, 'cargo'), `#!/bin/sh\nprintf "%s\\n" '{"packages":[],"resolve":{"nodes":[]}}'\n`, { mode: 0o700 });
  writeFileSync(join(root, 'xcrun'), '#!/bin/sh\nprintf "%s\\n" "$RUNNER_TEMP/pnpm"\n', { mode: 0o700 });
  writeFileSync(join(root, 'pnpm'), `#!/bin/sh
if [ "$1" = '--version' ]; then echo 11.9.0; exit; fi
if [ "$1 $2 $3" != 'exec tauri bundle' ]; then exit 2; fi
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
      cwd: root,
      env: { ...process.env, RUNNER_TEMP: root, npm_execpath: join(root, 'pnpm'), PATH: root + delimiter + process.env.PATH,
        TAURI_SIGNING_PRIVATE_KEY: 'test-key', DMG_FAILURE: failure, FAIL_EACH_ATTEMPT: persistent ? '1' : '0' },
      encoding: 'utf8',
    });
    assert.equal(result.status, expected.includes('bundled') ? 0 : 1, result.stderr);
    assert.deepEqual(readFileSync(join(root, 'attempts'), 'utf8').trim().split('\n'), expected);
    assert.ok(result.stderr.includes(failure));
  }
});
