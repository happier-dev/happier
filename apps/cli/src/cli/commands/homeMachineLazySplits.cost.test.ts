import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

const cliRoot = projectPath();
const repoRoot = resolve(cliRoot, '../..');
const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');

function resolveTs(base: string): string | null {
  if (existsSync(`${base}.ts`)) return `${base}.ts`;
  if (existsSync(join(base, 'index.ts'))) return join(base, 'index.ts');
  if (existsSync(`${base}.mts`)) return `${base}.mts`;
  return null;
}

const ENTRY_POINTS = [
  'src/cli/commands/home.ts',
  'src/cli/commands/home/createLocalPersonalHome.ts',
  'src/cli/commands/machine.ts',
  'src/cli/commands/setup.ts',
  'src/auth/accountService/cliAccountServiceSetupEntry.ts',
  'src/cli/commands/capabilities.ts',
  'src/cli/commands/connect.ts',
  'src/cli/commands/doctor.ts',
  'src/cli/commands/bugReport.ts',
  'src/cli/commands/install.ts',
  'src/cli/commands/relay.ts',
  'src/cli/commands/automation.ts',
  'src/cli/commands/server.ts',
  'src/cli/commands/self.ts',
  'src/cli/commands/selfUpdate.ts',
  'src/cli/commands/service.ts',
  'src/cli/commands/profiles.ts',
  'src/cli/commands/actions.ts',
] as const;

type EntryPoint = (typeof ENTRY_POINTS)[number];

let eagerGraphsByEntry: ReadonlyMap<EntryPoint, readonly string[]>;

beforeAll(async () => {
  const outdir = mkdtempSync(join(tmpdir(), 'happier-cli-w8a-cost-'));
  try {
    const { metafile } = await build({
      absWorkingDir: cliRoot,
      entryPoints: [...ENTRY_POINTS],
      outdir,
      platform: 'node',
      format: 'esm',
      bundle: true,
      splitting: true,
      write: false,
      metafile: true,
      conditions: ['happier-source'],
      packages: 'external',
      external: ['onnxruntime-node', '*.node'],
      logLevel: 'silent',
      plugins: [{
        name: 'bundle-workspace-sources',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^@happier-dev\/protocol(?:\/.+)?$/ }, (args) => {
            if (args.path === '@happier-dev/protocol') {
              return { path: join(repoRoot, 'packages/protocol/src/index.ts') };
            }
            const subpath = args.path.slice('@happier-dev/protocol/'.length);
            const found = resolveTs(join(repoRoot, 'packages/protocol/src', subpath));
            return found ? { path: found } : undefined;
          });
          pluginBuild.onResolve({ filter: /^@happier-dev\/sync-client$/ }, () => ({
            path: join(repoRoot, 'packages/sync-client/src/index.ts'),
          }));
          pluginBuild.onResolve({ filter: /^@happier-dev\/cli-common(?:\/.+)?$/ }, (args) => {
            if (args.path === '@happier-dev/cli-common') {
              return { path: join(repoRoot, 'packages/cli-common/src/index.ts') };
            }
            const subpath = args.path.slice('@happier-dev/cli-common/'.length);
            const found = resolveTs(join(repoRoot, 'packages/cli-common/src', subpath));
            return found ? { path: found } : undefined;
          });
          pluginBuild.onResolve(
            { filter: /[/\\]generated[/\\](?:sqlite|mysql)-client(?:[/\\]|$)/ },
            (args) => ({ path: resolve(args.resolveDir, args.path), external: true }),
          );
          pluginBuild.onResolve({ filter: /^bun:/ }, (args) => ({ path: args.path, external: true }));
        },
      }],
    });

    const inputs = metafile!.inputs;
    const graphs = new Map<EntryPoint, readonly string[]>();
    for (const entry of ENTRY_POINTS) {
      const eager = new Set<string>();
      const pending: string[] = [entry];
      while (pending.length > 0) {
        const current = pending.pop()!;
        if (eager.has(current)) continue;
        eager.add(current);
        for (const dep of inputs[current]?.imports ?? []) {
          if (!dep.external && dep.kind !== 'dynamic-import') {
            pending.push(dep.path);
          }
        }
      }
      graphs.set(entry, [...eager].map((path) => path.replaceAll('\\', '/')));
    }
    eagerGraphsByEntry = graphs;
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}, 60_000);

describe('CLI heavy subcommand lazy-split cost contracts', () => {
  it('keeps protocol barrel, actionSpecs, actionExecutor, and liveSystemTasksRunner out of home, machine, setup, and cliAccountServiceSetupEntry', () => {
    const entries: readonly EntryPoint[] = [
      'src/cli/commands/home.ts',
      'src/cli/commands/home/createLocalPersonalHome.ts',
      'src/cli/commands/machine.ts',
      'src/cli/commands/setup.ts',
      'src/auth/accountService/cliAccountServiceSetupEntry.ts',
    ];
    for (const entry of entries) {
      const eager = eagerGraphsByEntry.get(entry) ?? [];
      expect(
        eager.filter((path) => path.endsWith('packages/protocol/src/index.ts')),
        `${entry} must not eagerly import packages/protocol/src/index.ts`,
      ).toEqual([]);
      expect(
        eager.filter((path) => path.endsWith('/actions/actionSpecs.ts') || path.endsWith('/actions/actionExecutor.ts')),
        `${entry} must not eagerly import monolithic actionSpecs or actionExecutor`,
      ).toEqual([]);
    }
    const homeGraph = eagerGraphsByEntry.get('src/cli/commands/home.ts') ?? [];
    for (const forbidden of [
      'src/capabilities/systemTasks/liveSystemTasksRunner.ts',
      'src/cli/commands/home/createLocalPersonalHome.ts',
      'src/cli/commands/setup.ts',
      'src/auth/directHomeQr/runCliDirectHomeQr.ts',
      'src/auth/accountService/linkCliHomeToAccountService.ts',
      'packages/cli-common/src/systemTasks/index.ts',
    ]) {
      expect(
        homeGraph.filter((path) => path.endsWith(forbidden)),
        `src/cli/commands/home.ts must not eagerly import ${forbidden}`,
      ).toEqual([]);
    }
    const createLocalGraph = eagerGraphsByEntry.get('src/cli/commands/home/createLocalPersonalHome.ts') ?? [];
    expect(
      createLocalGraph.filter((path) => path.endsWith('src/cli/commands/setup.ts')),
      'createLocalPersonalHome.ts must not eagerly import setup.ts',
    ).toEqual([]);

    const machineGraph = eagerGraphsByEntry.get('src/cli/commands/machine.ts') ?? [];
    for (const forbidden of [
      'src/capabilities/systemTasks/liveSystemTasksRunner.ts',
      'packages/cli-common/src/systemTasks/index.ts',
      'packages/protocol/src/actions/externalActionApi.ts',
    ]) {
      expect(
        machineGraph.filter((path) => path.endsWith(forbidden)),
        `src/cli/commands/machine.ts must not eagerly import ${forbidden}`,
      ).toEqual([]);
    }
  });

  it('keeps heavy branch-only runtime owners, actionSpecs, and externalActionApi out of remaining clean CLI command entrypoints', () => {
    const assertions: readonly (readonly [EntryPoint, readonly string[]])[] = [
      ['src/cli/commands/capabilities.ts', ['src/rpc/handlers/capabilities.ts']],
      ['src/cli/commands/connect.ts', ['src/cli/commands/connect/connectedAccountDaemonClient.ts']],
      ['src/cli/commands/doctor.ts', [
        'src/daemon/controlClient.ts',
        'src/cli/commands/service/repair/handleServiceRepairCliCommand.ts',
        'src/ui/doctor.ts',
        'src/ui/doctorSnapshot.ts',
      ]],
      ['src/cli/commands/bugReport.ts', ['src/diagnostics/bugReportCommandCore.ts']],
      ['src/cli/commands/install.ts', ['src/plugins/projection/registry/createResolvedContributionRegistry.ts']],
      ['src/cli/commands/relay.ts', ['src/cli/commands/relay/subcommands.ts']],
      ['src/cli/commands/automation.ts', [
        'src/api/automations.ts',
        'packages/protocol/src/actions/externalActionApi.ts',
      ]],
      ['src/cli/commands/server.ts', ['src/cli/commands/server/subcommands.ts']],
      ['src/cli/commands/self.ts', ['packages/cli-common/src/systemTasks/index.ts']],
      ['src/cli/commands/selfUpdate.ts', ['src/cli/commands/self.ts']],
      ['src/cli/commands/service.ts', [
        'src/daemon/service/cli.ts',
        'src/cli/commands/service/repair/handleServiceRepairCliCommand.ts',
      ]],
      ['src/cli/commands/profiles.ts', ['src/cli/commands/profiles/subcommands.ts']],
      ['src/cli/commands/actions.ts', [
        'src/cli/commands/session/shared/normalizeActionExecuteResult.ts',
        'packages/protocol/src/actions/externalActionApi.ts',
      ]],
      ['src/cli/commands/setup.ts', [
        'src/auth/accountService/cliAccountServiceSetupEntry.ts',
        'packages/cli-common/src/systemTasks/index.ts',
      ]],
    ];

    for (const [entry, forbiddenList] of assertions) {
      const eager = eagerGraphsByEntry.get(entry) ?? [];
      expect(
        eager.filter((path) => path.endsWith('packages/protocol/src/index.ts')),
        `${entry} must not eagerly import packages/protocol/src/index.ts`,
      ).toEqual([]);
      expect(
        eager.filter((path) => path.endsWith('/actions/actionSpecs.ts') || path.endsWith('/actions/externalActionApi.ts')),
        `${entry} must not eagerly import actionSpecs or externalActionApi`,
      ).toEqual([]);
      for (const forbidden of forbiddenList) {
        expect(
          eager.filter((path) => path.endsWith(forbidden)),
          `${entry} must not eagerly import ${forbidden}`,
        ).toEqual([]);
      }
    }
  });
});
