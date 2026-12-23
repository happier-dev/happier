import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const repoRoot = resolve(cliRoot, '../..');
const requireFromCliCommon = createRequire(resolve(repoRoot, 'packages/cli-common/package.json'));
const { build } = requireFromCliCommon('esbuild') as typeof import('esbuild');

async function collectStaticImportGraph(relativeEntry: string): Promise<readonly string[]> {
  const result = await build({
    entryPoints: [resolve(repoRoot, relativeEntry)],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'node',
    tsconfig: resolve(cliRoot, 'tsconfig.json'),
    conditions: ['happier-source'],
    external: ['node:*', 'fsevents', 'node-pty', '@napi-rs/*', 'better-sqlite3', 'keytar'],
    plugins: [{
      name: 'skip-dynamic-imports',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === 'dynamic-import') return { path: args.path, external: true };
          return null;
        });
      },
    }],
  });
  return Object.keys(result.metafile.inputs).map((file) => file.replaceAll('\\', '/'));
}

describe('CLI root help and internal subprocess entrypoint static import graphs', () => {
  it('enables quiet compile cache before loading root help and all 5 internal effect entrypoints', async () => {
    const indexSource = await readFile(resolve(cliRoot, 'src/index.ts'), 'utf8');
    const targets = [
      './machines/setup/effectInternal',
      './cli/commands/workspaceEffect',
      './daemon/computer/memberRuntimeInternal',
      './rpc/handlers/fileSystem/filesystemEffectInternal',
      './capabilities/installJobs/memberInstallEffect',
      './cli/rootHelp',
    ];
    for (const target of targets) {
      const importToken = `import('${target}')`;
      const targetIndex = indexSource.indexOf(importToken);
      expect(targetIndex, `Missing dynamic import ${importToken} in src/index.ts`).toBeGreaterThan(-1);
      const precedingWindow = indexSource.slice(Math.max(0, targetIndex - 450), targetIndex);
      expect(
        precedingWindow,
        `Entrypoint ${target} must call enableCliCompileCache({ quiet: true }) before importing its module`,
      ).toContain('enableCliCompileCache({ quiet: true })');
    }
  });

  it('keeps rootHelp.ts free of firstPartyRuntime barrel and Zod', async () => {
    const files = await collectStaticImportGraph('apps/cli/src/cli/rootHelp.ts');
    expect(files.some((file) => file.endsWith('firstPartyRuntime/index.ts'))).toBe(false);
    expect(files.some((file) => file.includes('/zod/'))).toBe(false);
  });

  it('keeps rootCommand.ts free of compiledCommands and actionSpecs', async () => {
    const files = await collectStaticImportGraph('apps/cli/src/cli/actions/rootCommand.ts');
    expect(files.some((file) => file.endsWith('cli/actions/compiledCommands.ts'))).toBe(false);
    expect(files.some((file) => file.endsWith('actions/actionSpecs.ts'))).toBe(false);
  });

  it.each([
    'apps/cli/src/machines/setup/effectInternal.ts',
    'apps/cli/src/daemon/computer/memberRuntimeInternal.ts',
    'apps/cli/src/capabilities/installJobs/memberInstallEffect.ts',
    'apps/cli/src/rpc/handlers/fileSystem/filesystemEffectInternal.ts',
  ])('keeps %s free of actionSpecs, actionExecutor, and barrel pulls', async (entry) => {
    const files = await collectStaticImportGraph(entry);
    expect(files.some((file) => file.endsWith('actions/actionSpecs.ts')), `${entry} pulled actionSpecs.ts`).toBe(false);
    expect(files.some((file) => file.endsWith('actions/actionExecutor.ts')), `${entry} pulled actionExecutor.ts`).toBe(false);
    expect(files.some((file) => file.endsWith('firstPartyRuntime/index.ts')), `${entry} pulled firstPartyRuntime/index.ts`).toBe(false);
    expect(files.some((file) => file.endsWith('packages/agents/src/index.ts')), `${entry} pulled packages/agents/src/index.ts`).toBe(false);
    expect(files.some((file) => file.endsWith('machines/managed/index.ts')), `${entry} pulled machines/managed/index.ts`).toBe(false);
    expect(files.some((file) => file.includes('specs/session/lifecycle')), `${entry} pulled specs/session/lifecycle`).toBe(false);
  }, 60_000);

  it('keeps the configuration every command and test loads free of the Action and Agent catalogs', async () => {
    const files = await collectStaticImportGraph('apps/cli/src/configuration.ts');
    for (const catalog of ['actions/actionSpecs.ts', 'packages/agents/src/index.ts']) {
      expect(files.filter((file) => file.endsWith(catalog))).toEqual([]);
    }
  }, 60_000);

  it('keeps extracted shared CLI helpers free of managed-machine and agents barrels', async () => {
    const presetHydrationFiles = await collectStaticImportGraph('apps/cli/src/machines/managed/presetHydration.ts');
    expect(presetHydrationFiles.some((file) => file.endsWith('machines/managed/index.ts'))).toBe(false);

    const agentBundleImportFiles = await collectStaticImportGraph('apps/cli/src/session/handoff/agentBundle/import.ts');
    expect(agentBundleImportFiles.some((file) => file.endsWith('packages/agents/src/index.ts'))).toBe(false);
  }, 60_000);
});
