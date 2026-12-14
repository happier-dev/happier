import { describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { RpcHandler } from '@/api/rpc/types';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';

// The real Client Action ingress stamps delegated authority; the test never
// manufactures an ActionExecutorContext or a credential principal.
describe('person-only contributed Action admission', () => {
  it('refuses a delegated Agent Client Action while its ordinary sibling still runs', async () => {
    const pluginId = 'acme.external';
    const machineId = 'machine-1';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [
        { id: 'inspect', title: 'Inspect', personOnly: true, scopes: ['global'],
          surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'], placementBindings: [], dangerLevel: 'safe',
          execution: { target: 'daemon' } },
        { id: 'ordinary', title: 'Ordinary', scopes: ['global'],
          surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'], placementBindings: [], dangerLevel: 'safe',
          execution: { target: 'daemon' } },
        { id: 'caller', title: 'Client caller', scopes: ['global'], surfaces: ['ui', 'agent', 'mcp'],
          placementBindings: [], dangerLevel: 'safe', execution: { target: 'client',
            client: { artifactId: 'client', exportName: 'activate' }, platforms: ['web'] } },
      ] } }),
      files: { 'daemon.mjs': `let effects = 0; export function activate(api) {
        api.actions.register('inspect', () => ({ effects: ++effects }));
        api.actions.register('ordinary', () => ({ effects: ++effects }));
      }` },
    }], runtimeOptions: { resolveCurrentMachineId: () => machineId } });
    try {
      const handlers = new Map<string, RpcHandler>();
      registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
        resolveRuntimeRegistry: async () => fixture.registry, resolveInstalledPackages: async () => [],
        resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: 'srv_person-only', machineId }),
      });
      const execute = handlers.get(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE);
      const occurrenceId = fixture.registry.readPluginOccurrenceId?.(pluginId);
      const sourceCustody = fixture.registry.readPluginSourceCustody?.(pluginId);
      const materializationRef = fixture.registry.resolveCurrentPluginMaterializationRef?.(pluginId);
      if (!execute || !occurrenceId || !sourceCustody || !materializationRef) throw new Error('Expected admitted Client Action');
      for (const executionSurface of ['agent', 'mcp'] as const) {
        const invoke = (localId: string) => execute({ machineId, qualifiedActionId: `${pluginId}/${localId}`,
          expectedContributorOccurrenceId: occurrenceId, executionSurface, input: {},
          invocation: { kind: 'clientPluginAction', clientActionBinding: {
            pluginId, contributionLocalId: 'caller', occurrenceId, sourceCustody, materializationRef,
          } },
        }, { signal: new AbortController().signal, callerAuthority: 'present_user' });
        expect(await invoke('inspect'), executionSurface).toEqual({ ok: false, code: 'present_user_required',
          actionHandlerInvocation: 'notStarted' });
        expect(await invoke('ordinary'), executionSurface).toEqual({ ok: true,
          result: { effects: executionSurface === 'agent' ? 1 : 2 } });
      }
    } finally { await fixture.dispose(); }
  });
});
