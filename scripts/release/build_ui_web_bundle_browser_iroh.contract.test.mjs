import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { buildUiWebBundle } from '../pipeline/release/build-ui-web-bundle.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

const SCRIPT_PATH = path.join(
  repoRoot,
  'scripts',
  'pipeline',
  'release',
  'build-ui-web-bundle.mjs',
);

function readScript() {
  return fs.readFileSync(SCRIPT_PATH, 'utf8');
}

test('a fresh ui web release packages the browser Iroh assets into its own export output', async t => {
  for (const requestedDir of ['', 'release/requested-export']) {
    await t.test(requestedDir ? 'caller-owned relative export' : 'release-owned temporary export', async t => {
      const repoRoot = await mkdtemp(path.join(tmpdir(), 'ui-web-iroh-release-'));
      t.after(() => rm(repoRoot, { recursive: true, force: true }));
      const args = ['--channel', 'preview', '--version', '1.2.3'];
      if (requestedDir) args.push('--dist-dir', requestedDir);

      let exportDir;
      const irohReached = new Error('browser Iroh tool reached');
      await assert.rejects(buildUiWebBundle({
        repoRoot,
        args,
        commandProbe: command => command === 'pnpm' || command === 'tar',
        // Expo and the Rust/WASM toolchain run in external processes.
        runCommand: async (command, args, options) => {
          assert.equal(options.cwd, repoRoot);
          if (args[0] === 'apps/ui/scripts/ensureWorkspacePackagesBuilt.mjs'
            || args[0] === 'apps/ui/scripts/perf/measureWebEntry.mjs') return;
          if (command === 'pnpm' && args.includes('expo') && args.includes('export')) {
            exportDir = args[args.indexOf('--output-dir') + 1];
            if (requestedDir) {
              assert.equal(exportDir, path.join(repoRoot, requestedDir));
            } else {
              assert.equal(path.dirname(exportDir), path.join(repoRoot, 'dist', 'release-work'));
              assert.match(path.basename(exportDir), /^ui-web-dist-/u);
            }
            await mkdir(exportDir, { recursive: true });
            await writeFile(path.join(exportDir, 'index.html'), 'fresh Expo output');
            return;
          }
          if (args[0] === 'apps/ui/tools/iroh/buildBrowserIrohAssets.mjs') {
            assert.ok(exportDir, 'browser Iroh packaging starts after Expo');
            const outputDir = args[args.indexOf('--output-dir') + 1];
            assert.equal(outputDir, exportDir);
            assert.equal(await readFile(path.join(outputDir, 'index.html'), 'utf8'), 'fresh Expo output');
            throw irohReached;
          }
          assert.fail(`unexpected release command: ${command} ${args[0]}`);
        },
      }), error => error === irohReached);

      if (requestedDir) {
        assert.equal(await readFile(path.join(exportDir, 'index.html'), 'utf8'), 'fresh Expo output');
      } else {
        await assert.rejects(stat(exportDir), { code: 'ENOENT' });
      }
      await assert.rejects(stat(path.join(repoRoot, 'apps', 'ui', 'public')), { code: 'ENOENT' });
    });
  }
});

test('--skip-build requires complete verified browser Iroh assets without rebuilding or mutating them', () => {
  // --skip-build means the caller supplies a prebuilt web output; the browser
  // Iroh assets are whatever that output already carries. The wasm build must
  // run at most once — only on the fresh path — and the skip path may only
  // read: it verifies that the prebuilt output is self-consistent and fails on
  // bytes the build did not produce. Missing assets are incomplete rather than
  // an implicit second browser-disabled release shape.
  const script = readScript();
  assert.equal(script.split('buildBrowserIrohAssets.mjs').length - 1, 1);

  assert.ok(
    script.includes('verifyBrowserIrohAssets'),
    'expected the prebuilt output to be verified',
  );
  const skipPath = script.indexOf('} else {');
  assert.notEqual(skipPath, -1, 'expected an explicit skip-build branch');
  assert.ok(
    script.indexOf('verifyBrowserIrohAssets({ outputRoot: distDir })') > skipPath,
    'the skip-build branch must verify the caller-supplied dist',
  );
  assert.ok(
    /verification\.status !== 'ok'/u.test(script),
    'every non-ok verification result, including missing, must fail the release',
  );
});
