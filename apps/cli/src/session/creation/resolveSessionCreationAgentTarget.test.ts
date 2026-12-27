import axios from 'axios';
import { expect, it, vi } from 'vitest';

import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { createDaemonPluginRegistryRuntimeLifecycle } from '@/plugins/runtime/reload/registryRuntimeLifecycle';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { parseSessionCreateSpawnOptions } from '@/cli/commands/session/create/parseSessionCreateSpawnOptions';
import { resolveSessionCreationAgentTarget } from './resolveSessionCreationAgentTarget';
import { projectManifestAgentFields } from '@/plugins/projection/registry/projectManifestAgentFields';

it.each([true, false])('reads native sandbox support=%s from the admitted Agent declaration', supported => {
  const agent = projectManifestAgentFields({ pluginId: 'acme.sandbox-agent', provenance: 'external', source: { kind: 'path' },
    definition: { id: 'native', title: 'Native Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true },
        ...(supported ? { nativeSandbox: { off: true } } : {}) } } });
  if (!agent.identity) throw new Error('Expected the projected Agent identity');
  expect(resolveSessionCreationAgentTarget({ kind: 'agent', identity: agent.identity }, {
    agentDefinitionsById: new Map([[agent.id, agent]]), pluginEnablementById: {},
  })).toMatchObject({ nativeSandboxAvailable: supported });
});

it.each([
  ['plugin_account_execution_unavailable', 'Account plugin execution is unavailable.'],
  ['plugin_disabled', 'This Agent plugin is disabled. Re-enable it in Plugins before starting a Session.'],
] as const)(
  'preserves the catalog admission refusal %s with guidance for Session creators', (code, message) => {
    const catalog = {
      agentDefinitionsById: new Map(),
      pluginEnablementById: {
        'happier.agent.codex': { enabled: false, machineEnabled: true,
          accountEnabled: code === 'plugin_disabled' ? false : undefined,
          ...(code === 'plugin_account_execution_unavailable' ? { unavailableCode: code } : {}) },
      },
    };
    expect(() => resolveSessionCreationAgentTarget({ kind: 'agent', identity: {
      pluginId: 'happier.agent.codex', localId: 'codex',
    } }, catalog)).toThrow(expect.objectContaining({ code, message }));
    expect(resolveSessionCreationAgentTarget({ kind: 'agent', identity: {
      pluginId: 'absent.plugin', localId: 'unknown',
    } }, catalog)).toBeNull();
  },
);

it.each([false, true])('prepares exact and short Agent names for another Machine when the local switch is %s', async localEnabled => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-session-remote-agent-' }, async ({ homeDir }) => {
    const controller = createPluginReloadController({ happyHomeDir: homeDir });
    const pluginId = 'happier.agent.pi';
    try {
      if (!localEnabled) {
        const store = createPluginRegistryStateStore({ happyHomeDir: homeDir,
          runtimeLifecycle: createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir: homeDir, reloadController: controller }) });
        await store.setEnabled(pluginId, false);
      }

      // Each Machine's cold catalog is scoped to its own process.
      vi.resetModules();
      const [
        { normalizeSessionCreateSpawnRequest },
        { createPrepareSessionSpawnInput },
        { getResolvedContributionRegistry },
        { resolveBundledPluginEnablement },
        { pluginReloadController },
        { createAdmittedPluginRuntimeFixture },
        { resolveSpawnBackendIdentity },
        { projectSessionSpawnFailure },
      ] = await Promise.all([
        import('@/cli/commands/session/create/normalizeSessionCreateSpawnRequest'),
        import('./prepareSessionSpawnInput'),
        import('@/plugins/projection/registry/builtIn/snapshot'),
        import('@/plugins/projection/registry/builtIn/enablement'),
        import('@/plugins/runtime/reload/singleton'),
        import('@/plugins/testkit/admittedRuntime'),
        import('@/daemon/spawn/resolveSpawnBackendIdentity'),
        import('./projectSessionSpawnFailure'),
      ]);
      const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
      const serverId = 'test-home';
      const machineId = 'local-machine';
      const serverHttpBaseUrl = 'https://home.test';
      const http = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
      try {
        const prepare = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain',
          sessionId: 'parent-session', ctx: null, serverId, serverHttpBaseUrl,
          machineActionDirectTargetTransport: { machineId, invoke: async () => { throw new Error('Unexpected local Machine RPC'); } },
        }, { serverId, serverHttpBaseUrl }, {
          spawnConnectedServicesList: async () => { throw new Error('No Connected Account was requested'); },
        });
        const context = { surface: 'agent', authority: 'account_automation', defaultSessionId: 'parent-session',
          actionCaller: { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 } } as const;

        const authored = await Promise.all(['agent:happier.agent.pi/pi', 'pi'].map(async name => {
          const { spawnRequest } = parseSessionCreateSpawnOptions(['create', '--path', '/repo',
            '--machine-id', 'remote-machine', '--agent', name]);
          return (await normalizeSessionCreateSpawnRequest(spawnRequest)).input;
        }));
        if (!localEnabled) {
          await expect(prepare({ ...authored[0]!, executionTarget: { serverId, machineId } }, context))
            .rejects.toMatchObject({ code: 'plugin_disabled' });
        }
        const prepared = await Promise.all(authored.map(input => prepare(input, context)));

        const destination = await createAdmittedPluginRuntimeFixture({
          controller: pluginReloadController,
          runtimeOptions: { pluginIds: [], contributes: getResolvedContributionRegistry({
            pluginEnablementById: resolveBundledPluginEnablement({
              pluginIds: [pluginId], machineEnabledById: { [pluginId]: !localEnabled },
            }),
          }) },
        });
        try {
          for (const recipe of prepared) {
            expect(recipe.input.executionTarget?.machineId).toBe('remote-machine');
            const result = await resolveSpawnBackendIdentity({ existingSessionId: '', resume: '',
              agentTarget: recipe.input.agentTarget, backendTarget: undefined, credentials: null });
            if (localEnabled) {
              expect(result).toMatchObject({ ok: false, error: {
                type: 'error', errorDetail: { kind: 'launch_error', code: 'plugin_disabled' },
              } });
              if (result.ok || result.error.type !== 'error') throw new Error('Expected a destination refusal');
              expect(projectSessionSpawnFailure(result.error)).toMatchObject({ launchError: result.error.errorDetail });
            } else {
              expect(result).toMatchObject({ ok: true, catalogAgentId: 'pi' });
            }
          }
        } finally {
          await destination.dispose();
        }
      } finally {
        http.mockRestore();
      }
    } finally {
      await controller.shutdown();
    }
  });
});
