import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsCounts = vi.hoisted(() => ({
  existsSync: 0,
  statSync: 0,
  readdirSync: 0,
  readFileSyncByPath: new Map<string, number>(),
  reset() {
    this.existsSync = 0;
    this.statSync = 0;
    this.readdirSync = 0;
    this.readFileSyncByPath.clear();
  },
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: ((...args: Parameters<typeof actual.existsSync>) => {
      fsCounts.existsSync += 1;
      return actual.existsSync(...args);
    }) as typeof actual.existsSync,
    statSync: ((...args: Parameters<typeof actual.statSync>) => {
      fsCounts.statSync += 1;
      return actual.statSync(...args);
    }) as typeof actual.statSync,
    readdirSync: ((...args: Parameters<typeof actual.readdirSync>) => {
      fsCounts.readdirSync += 1;
      return actual.readdirSync(...args);
    }) as typeof actual.readdirSync,
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      const key = String(args[0]);
      fsCounts.readFileSyncByPath.set(key, (fsCounts.readFileSyncByPath.get(key) ?? 0) + 1);
      return actual.readFileSync(...args);
    }) as typeof actual.readFileSync,
  };
});

import { resolvePluginAuthorWorkspaceLoadOptions } from './hostSdkResolution';

describe('W33-F hostSdkResolution FS syscall cost contract', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    fsCounts.reset();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('replaces O(11 * exports) per-export existsSync/statSync storms with per-directory readdirSync caching and single package.json reads', async () => {
    const repoRoot = await mkdtemp(join(tmpdir(), 'happier-w33f-hostsdk-'));
    dirs.push(repoRoot);

    await writeFile(
      join(repoRoot, 'package.json'),
      JSON.stringify({ name: 'fixture-repo', private: true, workspaces: ['packages/*', 'packages/plugins/*'] }),
    );
    await writeFile(join(repoRoot, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    await writeFile(
      join(repoRoot, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\n  - "packages/plugins/*"\n',
    );

    const sharedPkgRoot = join(repoRoot, 'packages', 'shared-lib');
    const exportsMap: Record<string, { 'happier-source': string; default: string }> = {
      '.': { 'happier-source': './src/index.ts', default: './dist/index.js' },
    };
    await mkdir(join(sharedPkgRoot, 'src'), { recursive: true });
    await writeFile(join(sharedPkgRoot, 'src', 'index.ts'), 'export const root = 1;\n');

    // Create 5 subdirectories with 20 modules each = 100 subpath exports.
    for (let g = 0; g < 5; g += 1) {
      const groupDir = join(sharedPkgRoot, 'src', `group${g}`);
      await mkdir(groupDir, { recursive: true });
      for (let i = 0; i < 20; i += 1) {
        const modName = `mod${i}`;
        await writeFile(join(groupDir, `${modName}.ts`), `export const v = ${i};\n`);
        exportsMap[`./group${g}/${modName}`] = {
          'happier-source': `./src/group${g}/${modName}.ts`,
          default: `./dist/group${g}/${modName}.js`,
        };
      }
    }
    // Add one shadowed index target (group0/shadowed.ts + group0/shadowed/index.ts) to prove exact shadowing semantics stay intact.
    await mkdir(join(sharedPkgRoot, 'src', 'group0', 'shadowed'), { recursive: true });
    await writeFile(join(sharedPkgRoot, 'src', 'group0', 'shadowed.ts'), 'export const file = 1;\n');
    await writeFile(join(sharedPkgRoot, 'src', 'group0', 'shadowed', 'index.ts'), 'export const idx = 2;\n');
    exportsMap['./group0/shadowed'] = {
      'happier-source': './src/group0/shadowed/index.ts',
      default: './dist/group0/shadowed/index.js',
    };

    await writeFile(
      join(sharedPkgRoot, 'package.json'),
      JSON.stringify({
        name: '@happier-dev/shared-lib',
        version: '0.0.0',
        exports: exportsMap,
      }),
    );

    const pluginRoot = join(repoRoot, 'packages', 'plugins', 'fixture-alpha');
    await mkdir(join(pluginRoot, 'src'), { recursive: true });
    await writeFile(join(pluginRoot, 'src', 'index.ts'), 'export const plugin = true;\n');
    await writeFile(
      join(pluginRoot, 'package.json'),
      JSON.stringify({
        name: '@happier-dev/plugins-fixture-alpha',
        version: '0.0.0',
        dependencies: {
          '@happier-dev/shared-lib': 'workspace:*',
        },
        exports: {
          '.': { 'happier-source': './src/index.ts', default: './dist/index.js' },
        },
      }),
    );

    fsCounts.reset();
    const { aliases } = await resolvePluginAuthorWorkspaceLoadOptions(pluginRoot);

    // Shadowed export must stay an exact alias; unshadowed exports collapse to prefix alias.
    expect(aliases['@happier-dev/shared-lib/group0/shadowed']).toBe(
      join(sharedPkgRoot, 'src', 'group0', 'shadowed', 'index.ts'),
    );
    expect(aliases['@happier-dev/shared-lib/']).toBe(join(sharedPkgRoot, 'src'));

    // BEFORE: >= 1,000 existsSync/statSync syscalls (11 per export across 101 exports) + 3 reads of plugin package.json!
    // AFTER: per-directory readdirSync cache reduces total metadata syscalls by > 30x, and plugin package.json is read once.
    const totalMetaSyscalls = fsCounts.existsSync + fsCounts.statSync + fsCounts.readdirSync;
    expect(totalMetaSyscalls).toBeLessThanOrEqual(40);
    expect(fsCounts.existsSync).toBeLessThanOrEqual(10);

    // BEFORE: 4 reads of plugin package.json (3 in hostSdkResolution + 1 in cli-common closure).
    // AFTER: <= 2 reads (1 in hostSdkResolution + 1 in cli-common closure).
    const pluginPkgPath = join(pluginRoot, 'package.json');
    const pluginPkgReads = [...fsCounts.readFileSyncByPath.entries()]
      .filter(([path]) => path.endsWith('fixture-alpha/package.json'))
      .reduce((sum, [, count]) => sum + count, 0);
    expect(pluginPkgReads).toBeLessThanOrEqual(2);
    expect(pluginPkgPath).toBeTruthy();
  });
});
