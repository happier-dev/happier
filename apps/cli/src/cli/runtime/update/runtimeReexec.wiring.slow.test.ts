import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveCliSourceRuntimeFlags } from '@/utils/spawnHappyCLI';

function createRuntimePackage(homeDir: string, packageName: string, marker: string): void {
  const runtimePackageDir = join(homeDir, 'runtime', 'node_modules', ...packageName.split('/'));
  mkdirSync(join(runtimePackageDir, 'dist'), { recursive: true });
  writeFileSync(
    join(runtimePackageDir, 'package.json'),
    JSON.stringify({ name: packageName, version: '99.0.0' }, null, 2),
  );
  writeFileSync(join(runtimePackageDir, 'dist', 'index.mjs'), `console.log("${marker}");\n`);
}

function runCliVersion(homeDir: string, envOverrides?: NodeJS.ProcessEnv): string {
  const result = spawnSync(process.execPath, [...resolveCliSourceRuntimeFlags(), join(process.cwd(), 'src', 'index.ts'), '--version'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HAPPIER_HOME_DIR: homeDir,
      HAPPIER_VARIANT: 'stable',
      HAPPIER_CLI_UPDATE_CHECK: '0',
      ...envOverrides,
    },
    encoding: 'utf-8',
  });
  if (result.error) throw result.error;
  expect(result.status).toBe(0);
  return result.stdout;
}

describe('runtime re-exec wiring', () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-execs to runtime entrypoint when runtime is installed', () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-cli-runtime-home-'));
    tempDirs.push(homeDir);
    createRuntimePackage(homeDir, '@happier-dev/cli', 'RUNTIME_ENTRYPOINT');
    const stdout = runCliVersion(homeDir);
    expect(stdout).toContain('RUNTIME_ENTRYPOINT');
  }, 120000);

  it('respects HAPPIER_CLI_UPDATE_PACKAGE_NAME for runtime resolution', () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'happier-cli-runtime-home-'));
    tempDirs.push(homeDir);
    createRuntimePackage(homeDir, '@company/happier-cli', 'RUNTIME_ENTRYPOINT_OVERRIDE');
    const stdout = runCliVersion(homeDir, {
      HAPPIER_CLI_UPDATE_PACKAGE_NAME: '@company/happier-cli',
    });
    expect(stdout).toContain('RUNTIME_ENTRYPOINT_OVERRIDE');
  }, 120000);
});
