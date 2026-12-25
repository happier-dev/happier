import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';
import { readEagerSourceModules } from '@/testkit/sourceModuleGraph';

const cliRoot = projectPath();

const readEagerStaticGraphs = (entryPoints: readonly string[]) => readEagerSourceModules(entryPoints, {
  packages: 'external',
  plugins: [{
    name: 'bundle-workspace-sources',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^@happier-dev\/sync-client$/ }, () => ({
        path: join(cliRoot, '../../packages/sync-client/src/index.ts'),
      }));
      pluginBuild.onResolve({ filter: /^@happier-dev\/protocol\/actions\// }, (args) => {
        const subpath = args.path.slice('@happier-dev/protocol/'.length);
        return { path: join(cliRoot, '../../packages/protocol/src', `${subpath}.ts`) };
      });
      pluginBuild.onResolve({ filter: /^@happier-dev\/protocol\/deployments\// }, (args) => {
        const subpath = args.path.slice('@happier-dev/protocol/'.length);
        return { path: join(cliRoot, '../../packages/protocol/src', `${subpath}.ts`) };
      });
    },
  }],
});

describe('CLI/session-host lazy-split import cost contracts', () => {
  it('keeps generatedBundledActionCliHelp (1.89 MB) out of non-help command static graphs', async () => {
    const entries = [
      'src/cli/commands/actions.ts',
      'src/cli/commands/session/help.ts',
      'src/cli/commands/session/index.ts',
      'src/cli/commands/browser.ts',
      'src/cli/commands/browserHelp.ts',
      'src/cli/commands/mcp.ts',
      'src/cli/commands/mcp/help.ts',
    ] as const;
    const graphs = await readEagerStaticGraphs(entries);
    for (const [entry, eager] of graphs) {
      expect(
        eager.filter((path) => path.includes('generatedBundledActionCliHelp')),
        `${entry} must not eagerly import generatedBundledActionCliHelp`,
      ).toEqual([]);
    }
  }, 120_000);

  it('keeps monolithic actionSpecs and compiledCommands out of sessionHostReadiness and Action CLI command adapters', async () => {
    const entries = [
      'src/cli/commands/sessionHostReadiness.ts',
      'src/cli/commands/mcp.ts',
      'src/cli/actions/adapters/mcpServersArgv.ts',
      'src/cli/commands/browser.ts',
      'src/daemon/browser/sidecar/sandbox.ts',
      'src/cli/commands/notify.ts',
      'src/cli/commands/teams/teamLogoCommand.ts',
      'src/cli/actions/adapters/registrySourcesArgv.ts',
      'src/cli/actions/skillsNameArgAdapter.ts',
      'src/cli/commands/agents.ts',
    ] as const;
    const graphs = await readEagerStaticGraphs(entries);
    for (const [entry, eager] of graphs) {
      expect(
        eager.filter((path) => path.endsWith('/actions/actionSpecs.ts') || path.endsWith('/actions/compiledCommands.ts')),
        `${entry} must not eagerly pull monolithic actionSpecs or compiledCommands`,
      ).toEqual([]);
    }
  }, 180_000);

  it('keeps heavy branch-only runtime owners out of mcp, browser, actions, finiteOutcome, session/index, and status entry graphs', async () => {
    const assertions: readonly (readonly [string, readonly string[]])[] = [
      ['src/cli/commands/mcp.ts', [
        'src/cli/commands/mcp/deps.ts',
        'src/cli/actions/adapters/mcpServersArgv.ts',
        'actions/actionExecutor.ts',
      ]],
      ['src/cli/commands/browser.ts', [
        'src/daemon/browser/sidecar/sandbox.ts',
        'src/daemon/browser/sidecar/source.ts',
      ]],
      ['src/cli/actions/finiteOutcome.ts', [
        'deployments/deploymentActionsV1.ts',
        'actions/operations/v1.ts',
        'actions/specs/actionOperations.ts',
      ]],
      ['src/cli/commands/actions.ts', [
        'src/cli/actions/discoveryHelp.ts',
        'src/plugins/projection/registry/sources/generatedBundledActionCliHelp.ts',
      ]],
      ['src/cli/commands/session/index.ts', [
        'src/cli/commands/session/shared/normalizeActionExecuteResult.ts',
        'src/persistence.ts',
      ]],
      ['src/cli/commands/status.ts', [
        'src/cli/commands/service/repair/handleServiceRepairCliCommand.ts',
      ]],
    ];
    const graphs = await readEagerStaticGraphs(assertions.map(([entry]) => entry));
    for (const [entry, forbidden] of assertions) {
      const eager = graphs.get(entry)!;
      for (const target of forbidden) {
        expect(
          eager.filter((path) => path.endsWith(target)),
          `${entry} must not eagerly import ${target}`,
        ).toEqual([]);
      }
    }
  }, 180_000);
});
