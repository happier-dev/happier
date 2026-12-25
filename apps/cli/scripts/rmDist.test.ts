import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { createTempDirSync } from '../src/testkit/fs/tempDir';
import { WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE, withWorkspaceBundleLock } from '../../../scripts/workspaces/workspaceBundleLock.mjs';
import { main, resolveDistDir } from './rmDist.mjs';

const workspaceBundleLockModulePath = fileURLToPath(
  new URL('../../../scripts/workspaces/workspaceBundleLock.mjs', import.meta.url),
);

describe('rmDist', () => {
  it.each([
    { argv: [], expected: 'dist' },
    { argv: ['--foo'], expected: 'dist' },
    { argv: ['build-out'], expected: 'build-out' },
    { argv: ['/'], expected: 'dist' },
    { argv: ['../../..'], expected: 'dist' },
    { argv: ['dist/../..'], expected: 'dist' },
    { argv: ['.'], expected: 'dist' },
    { argv: ['./dist'], expected: 'dist' },
  ])('resolves $argv to the removable directory $expected (flags, absolute, traversal and dot segments fall back to dist)', ({ argv, expected }) => {
    expect(resolveDistDir(['node', 'rmDist.mjs', ...argv])).toBe(expected);
  });

  it('keeps the previous package-dist entrypoint available while removing dist', async () => {
    const rootDir = createTempDirSync('happier-cli-rm-dist-preserve-package-dist-');
    const originalCwd = process.cwd();
    try {
      mkdirSync(join(rootDir, 'dist'), { recursive: true });
      mkdirSync(join(rootDir, 'package-dist'), { recursive: true });
      writeFileSync(join(rootDir, 'dist', 'index.mjs'), 'export const staleDist = true;\n', 'utf8');
      writeFileSync(join(rootDir, 'package-dist', 'index.mjs'), 'export const previous = true;\n', 'utf8');
      process.chdir(rootDir);

      // This case covers dist removal only; the lock owner has its own case below.
      await main(['node', 'rmDist.mjs'], {
        skipLock: true,
      });

      expect(existsSync(join(rootDir, 'dist', 'index.mjs'))).toBe(false);
      expect(existsSync(join(rootDir, 'package-dist', 'index.mjs'))).toBe(true);
    } finally {
      process.chdir(originalCwd);
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('preserves dist while another shared CLI build owns the lock', async () => {
    const rootDir = createTempDirSync('happier-cli-rm-dist-lock-');
    const originalCwd = process.cwd();
    try {
      mkdirSync(join(rootDir, 'dist'), { recursive: true });
      mkdirSync(join(rootDir, 'package-dist'), { recursive: true });
      writeFileSync(join(rootDir, 'package-dist', 'index.mjs'), 'export const previous = true;\n', 'utf8');
      process.chdir(rootDir);

      vi.stubEnv('HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED', '0');
      const lockPath = resolve(rootDir, '.project', 'tmp', 'cli-shared-deps-build.lock');
      await withWorkspaceBundleLock(
        async () => {
          await expect(
            main(['node', 'rmDist.mjs'], {
              lockModulePath: workspaceBundleLockModulePath,
              lockPath,
            }),
          ).rejects.toMatchObject({ code: WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE });
          expect(existsSync(join(rootDir, 'dist'))).toBe(true);
          expect(existsSync(join(rootDir, 'package-dist', 'index.mjs'))).toBe(true);
        },
        { lockPath },
      );
    } finally {
      vi.unstubAllEnvs();
      process.chdir(originalCwd);
      rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
