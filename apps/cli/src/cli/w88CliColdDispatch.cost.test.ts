import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import * as policyEval from '@happier-dev/protocol/plugins/contributions/policy-evaluation';
import {
  findActionCliCommandPattern,
  resolveActionCliCommandPathCompletionCandidates,
  type ActionCliCommandPathDeclaration,
} from './actions/commandPatterns';
import { readSkillDirectoryInputV1 } from './actions/skillsDirectoryInputAdapter';
import { resolvePluginCommandProjection } from './pluginCommandProjection';

const CLI_DIR = fileURLToPath(new URL('../../', import.meta.url));
const REGISTER_SOURCE_RUNTIME = fileURLToPath(
  new URL('../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url),
);

describe('W88 P6 CLI cold start, command pattern index & skill reader cost contracts', () => {
  it('W1: cold-importing cli/dispatch.ts does not load ownerTag, configuration, accountDirectory, or zod locales', () => {
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ load(url, ctx, next) { loaded.push(url); return next(url, ctx); } });',
      'await import("./src/cli/dispatch.ts");',
      'console.log(JSON.stringify({',
      '  totalModules: loaded.length,',
      '  loadedOwnerTag: loaded.some(u => u.endsWith("/processes/ownerTag.ts")),',
      '  loadedConfiguration: loaded.some(u => u.endsWith("/apps/cli/src/configuration.ts")),',
      '  loadedAccountDirectory: loaded.some(u => u.includes("accountDirectory")),',
      '  loadedZodLocales: loaded.some(u => u.includes("zod/v4/locales/")),',
      '  loadedHostedSessionScope: loaded.some(u => u.endsWith("/hostedSessionScope.ts")),',
      '}));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', REGISTER_SOURCE_RUNTIME, '--input-type=module', '-e', code],
      { cwd: CLI_DIR, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as {
      totalModules: number;
      loadedOwnerTag: boolean;
      loadedConfiguration: boolean;
      loadedAccountDirectory: boolean;
      loadedZodLocales: boolean;
      loadedHostedSessionScope: boolean;
    };

    expect(report.loadedOwnerTag).toBe(false);
    expect(report.loadedConfiguration).toBe(false);
    expect(report.loadedAccountDirectory).toBe(false);
    expect(report.loadedZodLocales).toBe(false);
    expect(report.loadedHostedSessionScope).toBe(false);
    expect(report.totalModules).toBeLessThan(120);
  }, 60_000);

  it('W2: findActionCliCommandPattern and completion index by root word with zero Array.prototype.every calls and hoisted policy facts', () => {
    const commands: ActionCliCommandPathDeclaration[] = [];
    for (let r = 0; r < 100; r += 1) {
      for (let s = 0; s < 12; s += 1) {
        commands.push({
          actionId: `root${r}.sub${s}`,
          path: [`root${r}`, `sub${s}`],
          visibility: 'canonical',
          pattern: [`root${r}`, `sub${s}`],
        });
      }
    }
    const everySpy = vi.spyOn(Array.prototype, 'every');
    try {
      for (let i = 0; i < 50; i += 1) {
        const matched = findActionCliCommandPattern([`root${i}`, 'sub7'], commands);
        expect(matched?.actionId).toBe(`root${i}.sub7`);
        const nextWords = resolveActionCliCommandPathCompletionCandidates({
          commands,
          committed: [`root${i}`],
          prefix: 'sub1',
        });
        expect(nextWords).toEqual(['sub1', 'sub10', 'sub11']);
      }
      expect(everySpy).toHaveBeenCalledTimes(0);
    } finally {
      everySpy.mockRestore();
    }

    const factsSpy = vi.spyOn(policyEval, 'resolveInvocationContributionPolicyFacts');
    try {
      const actions = Array.from({ length: 40 }, (_, i) => ({
        pluginId: 'acme.tools',
        definition: { id: `act-${i}`, title: `Action ${i}`, availability: undefined },
        admittedTarget: {
          declaration: {
            surfaces: ['cli'],
            cli: { path: ['acme', `cmd-${i}`], description: `Run ${i}` },
          },
        },
      }));
      const projection = resolvePluginCommandProjection({
        registry: { actions } as any,
        reservedRoots: new Set<string>(),
      });
      expect(projection.commands.length).toBe(40);
      expect(factsSpy).toHaveBeenCalledTimes(1);
    } finally {
      factsSpy.mockRestore();
    }
  });

  it('W3: readSkillDirectoryInputV1 traverses multi-directory skill trees concurrently in deterministic sorted order and refuses symlinks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-skill-dir-'));
    try {
      for (let d = 0; d < 8; d += 1) {
        const sub = join(root, `dir-${String(d).padStart(2, '0')}`);
        await mkdir(sub, { recursive: true });
        for (let f = 0; f < 5; f += 1) {
          await writeFile(join(sub, `file-${f}.md`), `content-${d}-${f}`);
        }
      }
      const origAll = Promise.all.bind(Promise);
      let maxAllFanout = 0;
      const allSpy = vi.spyOn(Promise, 'all').mockImplementation(((iterable: any) => {
        const arr = Array.isArray(iterable) ? iterable : [...iterable];
        if (arr.length > maxAllFanout) maxAllFanout = arr.length;
        return origAll(arr);
      }) as typeof Promise.all);
      try {
        const files = await readSkillDirectoryInputV1(root);
        expect(files).toHaveLength(40);
        expect(files.map((f) => f.path)).toEqual([...files.map((f) => f.path)].sort((a, b) => a.localeCompare(b)));
        expect(maxAllFanout).toBeGreaterThanOrEqual(8);
      } finally {
        allSpy.mockRestore();
      }

      await symlink(join(root, 'dir-00', 'file-0.md'), join(root, 'bad-link.md'));
      await expect(readSkillDirectoryInputV1(root)).rejects.toMatchObject({ code: 'unsupported_entry' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
