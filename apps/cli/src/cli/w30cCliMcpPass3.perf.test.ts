import { describe, expect, it, vi } from 'vitest';

import { readEagerSourceModules } from '@/testkit/sourceModuleGraph';

const readEagerStaticGraphs = (entryPoints: readonly string[]) => readEagerSourceModules(entryPoints, {
  external: ['onnxruntime-node', '*.node', 'fsevents', 'cpu-features', 'ssh2', '@napi-rs/*', 'better-sqlite3', 'esbuild', 'tsx', 'electron'],
  plugins: [{
    name: 'skip-dynamic-imports',
    setup(buildContext) {
      buildContext.onResolve({ filter: /.*/ }, (args) => (
        args.kind === 'dynamic-import' ? { path: args.path, external: true } : null
      ));
    },
  }],
});

describe('W30-C CLI & MCP cold-start and hot-loop cost contracts', () => {
  it('keeps heavy daemon, plugin, auth, workflow, and configuration trees out of CLI & MCP bridge static graphs', async () => {
    const entries = [
      'src/cli/commands/daemonControl.ts',
      'src/cli/commands/daemonStatus.ts',
      'src/cli/commands/pluginsManagementCommands.ts',
      'src/cli/commands/auth.ts',
      'src/cli/commands/auth/devices.ts',
      'src/cli/actions/workflowDocumentCommands.ts',
      'src/mcp/mcpToolCallRequestOptions.ts',
      'src/mcp/bridges/registerHappierBridgeTools.ts',
      'src/mcp/bridges/forwardingMcpServer.ts',
      'src/mcp/bridges/happierMcpStdioBridge.ts',
    ] as const;

    const graphs = await readEagerStaticGraphs(entries);

    const contracts: ReadonlyArray<readonly [typeof entries[number], number, readonly string[]]> = [
      ['src/cli/commands/daemonControl.ts', 50, [
        'src/daemon/controlClient.ts',
        'src/daemon/multiDaemon.ts',
        'src/daemon/ownership/evaluateCurrentDaemonOwner.ts',
        'src/daemon/restartDaemonAndWait.ts',
        'src/daemon/service/cli.ts',
        'src/cli/commands/service/repair/handleServiceRepairCliCommand.ts',
        'src/configuration.ts',
        'src/persistence.ts',
        'src/ui/logger.ts',
      ]],
      ['src/cli/commands/daemonStatus.ts', 50, [
        'src/configuration.ts',
      ]],
      ['src/cli/commands/pluginsManagementCommands.ts', 65, [
        'src/plugins/projection/catalog/installed.ts',
        'src/plugins/daemon/changeClient.ts',
        'src/daemon/controlClient.ts',
        'src/cli/commands/pluginInvocationLogsMachine.ts',
        'src/plugins/authoring/toolchain.ts',
        'src/plugins/distribution/npm/profiles/service.ts',
        'src/configuration.ts',
        'src/cli/actions/executeCommand.ts',
      ]],
      ['src/cli/commands/auth.ts', 45, [
        'src/ui/logger.ts',
        'src/cli/commands/auth/errorDiagnostic.ts',
        'src/api/client/classifyServerEndpointError.ts',
        'packages/protocol/src/ssh/commandFailure.ts',
      ]],
      ['src/cli/commands/auth/devices.ts', 45, [
        'src/session/actions/createCliActionExecutorFromCredentials.ts',
        'packages/protocol/src/actions/actionSpecs.ts',
        'src/persistence.ts',
        'src/configuration.ts',
        'src/server/serverSelection.ts',
      ]],
      ['src/cli/actions/workflowDocumentCommands.ts', 25, [
        'packages/protocol/src/workflows/actionsV1.ts',
        'src/cli/actions/executeCommand.ts',
        'src/cli/actions/singleCommandHelp.ts',
        'src/utils/path/expandHomeDirPath.ts',
      ]],
      ['src/mcp/mcpToolCallRequestOptions.ts', 10, [
        'src/configuration.ts',
      ]],
      // 157 modules, all but a few from the MCP client package itself: its Zod (95) and OpenTelemetry (44) modules.
      ['src/mcp/bridges/registerHappierBridgeTools.ts', 160, [
        'src/ui/logger.ts',
        'src/configuration.ts',
      ]],
      ['src/mcp/bridges/forwardingMcpServer.ts', 300, [
        'src/configuration.ts',
        'src/ui/logger.ts',
      ]],
      ['src/mcp/bridges/happierMcpStdioBridge.ts', 320, [
        'src/configuration.ts',
        'src/ui/logger.ts',
      ]],
    ];

    for (const [entry, maxModules, forbidden] of contracts) {
      const eager = graphs.get(entry)!;
      expect(eager.length, `${entry} static eager module count (${eager.length}) exceeds ${maxModules}`).toBeLessThanOrEqual(maxModules);
      for (const pattern of forbidden) {
        const hit = eager.find((mod) => mod.endsWith(pattern) || mod.includes(pattern));
        expect(hit, `${entry} must not eagerly import ${pattern}`).toBeUndefined();
      }
    }
  }, 60_000);

  it('skips serializeActionSpec schema compilation in human mode for session actions list', async () => {
    const serializeSpy = vi.fn((spec: { id: string; title: string }) => ({ id: spec.id, title: spec.title }));
    const fakeSpecs = Array.from({ length: 150 }, (_, index) => ({
      id: `demo.action_${index}`,
      title: `Demo Action ${index}`,
    }));

    vi.resetModules();
    vi.doMock('@happier-dev/protocol/actions/actionCatalog', () => ({
      listActionSpecsForCatalogSurface: () => fakeSpecs,
      serializeActionSpec: serializeSpy,
    }));
    vi.doMock('@/settings/actionsSettings', () => ({
      isActionEnabled: () => true,
    }));
    vi.doMock('@/session/actions/ensureCliActionPolicySettings', () => ({
      ensureCliActionPolicySettings: async () => undefined,
    }));
    const printedJson: unknown[] = [];
    vi.doMock('@/cli/output/jsonEnvelope', () => ({
      wantsJson: (argv: readonly string[]) => argv.includes('--json'),
      printJsonEnvelope: async (envelope: unknown) => { printedJson.push(envelope); },
    }));

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const { cmdSessionActionsList } = await import('./commands/session/actions/list');

      // Human mode must never compile ActionSpecs to JSON Schema via serializeActionSpec.
      await cmdSessionActionsList([]);
      expect(serializeSpy).toHaveBeenCalledTimes(0);
      expect(logSpy).toHaveBeenCalledWith('- demo.action_0: Demo Action 0');
      expect(logSpy).toHaveBeenCalledWith('- demo.action_149: Demo Action 149');

      // JSON mode must still serialize every spec accurately.
      await cmdSessionActionsList(['--json']);
      expect(serializeSpy).toHaveBeenCalledTimes(150);
      expect(printedJson).toHaveLength(1);
    } finally {
      logSpy.mockRestore();
      vi.doUnmock('@happier-dev/protocol/actions/actionCatalog');
      vi.doUnmock('@/settings/actionsSettings');
      vi.doUnmock('@/session/actions/ensureCliActionPolicySettings');
      vi.doUnmock('@/cli/output/jsonEnvelope');
      vi.resetModules();
    }
  }, 30_000);
});
