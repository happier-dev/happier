import { once } from 'node:events';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { projectPath } from '@/projectPath';
import { withTempDir } from '@/testkit/fs/tempDir';
import { spawnTestProcess } from '@/testkit/process/spawn';

// Compilation belongs to collection, not an operation deadline. Execute the
// emitted split import in a fresh process against the real bundled declarations.
const observation = await observeCompiledSelection();

async function observeCompiledSelection() {
  const cliRoot = projectPath();
  const repoDir = join(cliRoot, '../..');
  const temporaryRoot = join(cliRoot, 'node_modules/.cache');
  await mkdir(temporaryRoot, { recursive: true });
  return withTempDir('provider-selection-bundle-', async directory => {
    const { readWorkspacePackages, createWorkspaceSourceResolver, SOURCE_RUNTIME_OUTPUT_OPTIONS,
      SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE } = await import(
      /* @vite-ignore */ pathToFileURL(join(repoDir, 'packages/cli-common/sourceRuntimeEntries.mjs')).href
    );
    await Promise.all([
      cp(join(cliRoot, 'assets/bundled-plugin-manifests'), join(directory, 'assets/bundled-plugin-manifests'), { recursive: true }),
      cp(join(cliRoot, 'package.json'), join(directory, 'package.json')),
    ]);
    const publication = join(directory, '.project/tmp/bundled-plugin-publication');
    await mkdir(publication, { recursive: true });
    await writeFile(join(publication, 'failures.json'), '[]');
    await build({
      absWorkingDir: repoDir,
      entryPoints: [join(cliRoot, 'src/plugins/projection/registry/merged.ts')],
      outdir: join(directory, 'dist'),
      outExtension: { '.js': '.mjs' },
      bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node20',
      ...SOURCE_RUNTIME_OUTPUT_OPTIONS,
      banner: { js: SOURCE_RUNTIME_COMMONJS_BANNER }, define: SOURCE_RUNTIME_COMMONJS_DEFINE,
      conditions: ['happier-source'], tsconfig: join(cliRoot, 'tsconfig.json'), logLevel: 'silent',
      plugins: [createWorkspaceSourceResolver({ workspacePackages: await readWorkspacePackages(repoDir),
        requireFromProject: createRequire(join(cliRoot, 'package.json')) })],
    });
    const bundle = pathToFileURL(join(directory, 'dist/merged.mjs')).href;
    const child = spawnTestProcess(process.execPath, ['--input-type=module', '--eval', `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const opens = new Set();
      const openSync = fs.openSync;
      fs.openSync = (path, ...args) => {
        if (typeof path === 'string' && path.includes('/bundled-plugin-manifests/')) opens.add(path);
        return openSync(path, ...args);
      };
      syncBuiltinESMExports();
      const { resolveMergedContributionRegistry } = await import(${JSON.stringify(bundle)});
      const happyHomeDir = ${JSON.stringify(join(directory, 'home'))};
      const domain = await resolveMergedContributionRegistry({ happyHomeDir, contributionDomain: 'providers' });
      const domainReads = opens.size;
      const full = await resolveMergedContributionRegistry({ happyHomeDir });
      const registry = await resolveMergedContributionRegistry({ happyHomeDir,
        providerContributionKeys: ['happier.provider.deepseek/deepseek'] });
      process.stdout.write(JSON.stringify({
        domain: { keys: [...domain.providersByContributionKey.keys()], actions: domain.actions.length,
          agents: domain.agents.length, declarationReads: domainReads },
        full: { keys: [...full.providersByContributionKey.keys()], declarationReads: opens.size },
        exact: { keys: [...registry.providersByContributionKey.keys()],
          name: registry.providersByContributionKey.get('happier.provider.deepseek/deepseek')?.definition.name,
          actions: registry.actions.length, agents: registry.agents.length },
      }) + '\\n');
    `], { cwd: cliRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout?.on('data', chunk => { output += String(chunk); });
    child.stderr?.on('data', chunk => { errors += String(chunk); });
    const [code] = await once(child, 'close');
    if (code !== 0) throw new Error(`Compiled Provider selection exited ${code}: ${errors}`);
    type Projection = Readonly<{ keys: readonly string[]; actions: number; agents: number }>;
    return JSON.parse(output) as Readonly<{
      domain: Projection & Readonly<{ declarationReads: number }>;
      full: Readonly<{ keys: readonly string[]; declarationReads: number }>;
      exact: Projection & Readonly<{ name: string }>;
    }>;
  }, temporaryRoot);
}

it('loads the compiled registry dynamic import and selects the real Provider declaration', () => {
  expect(observation.exact).toEqual({ keys: ['happier.provider.deepseek/deepseek'], name: 'DeepSeek', actions: 0, agents: 0 });
});

it('reads fewer bundled declarations for Providers while preserving every admitted Provider', () => {
  expect(observation.domain.keys).toEqual(observation.full.keys);
  expect(observation.domain.keys).toContain('happier.provider.deepseek/deepseek');
  console.info('bundled declaration file opens', {
    full: observation.full.declarationReads, providers: observation.domain.declarationReads,
  });
  expect(observation.domain.declarationReads).toBeGreaterThan(0);
  expect(observation.domain.declarationReads).toBeLessThan(observation.full.declarationReads);
  expect(observation.domain).toMatchObject({ actions: 0, agents: 0 });
});
