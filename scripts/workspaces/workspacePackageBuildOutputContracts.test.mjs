import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path, { basename, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolvePnpmCommandInvocation } from './execPnpmCommand.mjs';

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const build = resolvePnpmCommandInvocation(['run', '--silent', 'build']);

for (const packagePath of [
  'packages/cli-common',
  'packages/peer-mediation',
  'packages/release-runtime',
  'packages/transfers',
  'packages/voice-modelpacks',
]) {
  test(`${packagePath} build honors the workspace staged output directory`, () => {
    const outputRoot = mkdtempSync(join(tmpdir(), `${basename(packagePath)}-staged-dist-`));
    try {
      const result = spawnSync(build.command, build.args, {
        ...(build.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        cwd: join(repoRoot, packagePath),
        encoding: 'utf8',
        env: {
          ...process.env,
          HAPPIER_WORKSPACE_DIST_OUTPUT_DIR: outputRoot,
        },
        timeout: 120_000,
      });

      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(existsSync(join(outputRoot, 'index.js')), true);
      assert.equal(existsSync(join(outputRoot, 'index.d.ts')), true);
    } finally {
      rmSync(outputRoot, { force: true, recursive: true });
    }
  });
}

test('packages/privacy-kit build honors the workspace staged output directory', () => {
  const packagePath = 'packages/privacy-kit';
  const outputRoot = mkdtempSync(join(tmpdir(), 'privacy-kit-staged-dist-'));
  try {
    const result = spawnSync(build.command, build.args, {
      ...(build.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      cwd: join(repoRoot, packagePath),
      encoding: 'utf8',
      env: {
        ...process.env,
        HAPPIER_WORKSPACE_DIST_OUTPUT_DIR: outputRoot,
      },
      timeout: 120_000,
    });

    assert.equal(result.status, 0, result.stderr || result.stdout);
    for (const outputFile of ['index.cjs', 'index.d.cts', 'index.d.mts', 'index.mjs']) {
      assert.equal(
        existsSync(join(outputRoot, outputFile)),
        true,
        `privacy-kit staged build must emit ${outputFile}`,
      );
    }
    assert.equal(
      existsSync(join(outputRoot, 'package.json')),
      false,
      'privacy-kit staged build must remove its temporary stage manifest',
    );
  } finally {
    rmSync(outputRoot, { force: true, recursive: true });
  }
});

for (const [label, windowsSourceDir] of [
  ['different volumes', 'C:\\Temp\\privacy-kit\\src'],
  ['mixed-case letters on the same volume', 'd:\\a\\privacy-kit\\src'],
]) {
  test(`packages/privacy-kit stages output with Windows paths on ${label}`, async (t) => {
    const outputDir = mkdtempSync(join(tmpdir(), 'privacy-kit-dist-test-'));
    const physicalOutputDir = realpathSync.native(outputDir);
    const sourceDir = realpathSync.native(join(repoRoot, 'packages/privacy-kit/src'));
    const buildUrl = new URL('../../packages/privacy-kit/scripts/build.mjs', import.meta.url);
    const originalScript = process.argv[1];
    const originalOutputDir = process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR;
    const originalRelative = path.relative;
    const windowsRelative = path.win32.relative('D:\\a\\privacy-kit\\.dist-stage', windowsSourceDir);
    const windowsAbsolute = path.win32.isAbsolute(windowsRelative);

    // Emulate the Windows path boundary, then run pkgroll against real files.
    t.mock.method(path, 'relative', (from, to) => from === physicalOutputDir && to === sourceDir && windowsAbsolute
      ? windowsRelative
      : originalRelative(from, to));
    const originalIsAbsolute = path.isAbsolute;
    t.mock.method(path, 'isAbsolute', value => (windowsAbsolute && value === windowsRelative) || originalIsAbsolute(value));
    syncBuiltinESMExports();
    try {
      process.argv[1] = fileURLToPath(buildUrl);
      process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR = outputDir;
      buildUrl.searchParams.set('test', label);
      await import(buildUrl.href);
      assert.deepEqual(readdirSync(outputDir).sort(), ['index.cjs', 'index.d.cts', 'index.d.mts', 'index.mjs']);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      process.argv[1] = originalScript;
      if (originalOutputDir === undefined) delete process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR;
      else process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR = originalOutputDir;
      rmSync(outputDir, { recursive: true, force: true });
    }
  });
}
