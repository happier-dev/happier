import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DEVCONTAINER_PLUGIN } from '@happier-dev/plugins-devcontainer/manifest';
import { DOCKER_SANDBOXES_PLUGIN } from '@happier-dev/plugins-machine-docker-sandboxes/manifest';
import { CRABBOX_PLUGIN } from '@happier-dev/plugins-machine-crabbox/manifest';
import { CUA_PLUGIN } from '@happier-dev/plugins-machine-cua/manifest';

import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCommittedContributedActionInvoker } from './createCommittedContributedActionDeps';

// Login persistence and the answering-app hop are external boundaries. The real
// manifest projection, Action executor, surface admission and approval policy run.
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(),
  readStoredCredentials: async () => null,
}));

// The real Details presenter imports the native Expo update adapter.
vi.mock('expo-updates', async () => {
  const { createExpoUpdatesMock } = await import('../../../../../../ui/sources/dev/testkit/mocks/expoUpdates');
  return createExpoUpdatesMock();
});

describe('bundled Machine prerequisite repair parity', () => {
  it.each(['agent', 'mcp', 'cli'] as const)('admits active prerequisite repairs and retires the Docker docs Action on %s', async surface => {
    const manifests = [DEVCONTAINER_PLUGIN.manifest, DOCKER_SANDBOXES_PLUGIN.manifest, CRABBOX_PLUGIN.manifest];
    // The person can require confirmation on CLI as well as automated surfaces.
    // Exercise that existing policy instead of assuming CLI's default asks.
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, actions: Object.fromEntries([
      { pluginId: DEVCONTAINER_PLUGIN.manifest.id, localId: 'install-cli' },
      { pluginId: CRABBOX_PLUGIN.manifest.id, localId: 'install' },
      { pluginId: DOCKER_SANDBOXES_PLUGIN.manifest.id, localId: 'install-runtime' },
      { pluginId: DOCKER_SANDBOXES_PLUGIN.manifest.id, localId: 'sign-in' },
    ].map(action => [formatQualifiedPluginActionId(action), { approvalRequiredSurfaces: [surface] }])) });
    const bundled = loadCurrentBundledPluginLocatorResult();
    const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult: {
      loadedPlugins: bundled.loadedPlugins.filter(plugin => manifests.some(manifest => manifest.id === plugin.pluginId))
        .map(plugin => ({ ...plugin, manifest: normalizePluginManifestV2(manifests.find(manifest => manifest.id === plugin.pluginId)!) })),
      diagnosticsByPluginId: {},
    }, provenance: 'first_party' }));
    const executeClientAction = vi.fn(async () => ({ ok: true as const, result: null }));
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
      contributes, pluginIds: manifests.map(manifest => manifest.id), executeClientAction,
      resolveCurrentMachineId: () => 'repair-machine',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'repair-server', machineId: 'repair-machine' }),
    } });
    try {
      const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), invokeContributedAction: createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
        // The person's consent is an external boundary. Reject through the
        // normal prompt contract instead of opening a real CLI prompt.
        requestCurrentIntent: async () => ({ status: 'rejected', code: 'plugin_action_current_intent_rejected' }),
      }) });
      const invoke = (pluginId: string, localId: string, input: Record<string, unknown> = {}) =>
        executor.execute('action.invoke', { action: { pluginId, localId }, input }, { surface, actionsSettings });
      const docs = invoke(DEVCONTAINER_PLUGIN.manifest.id, 'runtime-install-docs', { runtime: 'docker' });
      if (surface === 'agent') {
        // On this surface the Agent can ask the App to open the installation guide.
        await expect(docs).resolves.toMatchObject({ ok: true, result: null });
      } else {
        await expect(docs).resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_unavailable' });
      }
      for (const [pluginId, localId] of [
        [DEVCONTAINER_PLUGIN.manifest.id, 'install-cli'], [CRABBOX_PLUGIN.manifest.id, 'install'],
        [DOCKER_SANDBOXES_PLUGIN.manifest.id, 'install-runtime'],
      ] as const) {
        // Declining ordinary confirmation must not execute a native install.
        await expect(invoke(pluginId, localId))
          .resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_current_intent_rejected' });
      }
      if (surface === 'cli') {
        await expect(invoke(DOCKER_SANDBOXES_PLUGIN.manifest.id, 'sign-in'))
          .resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_current_intent_rejected' });
      }
      await expect(invoke(DOCKER_SANDBOXES_PLUGIN.manifest.id, 'install-docs'))
        .resolves.toMatchObject({ ok: false, errorCode: 'contributed_action_unavailable' });
      expect(executeClientAction).toHaveBeenCalledTimes(surface === 'agent' ? 1 : 0);
    } finally { await fixture.dispose(); }
  });

  it('shows the GitHub rate-limit cause in Install Cua Action Details', async () => {
    const manifest = CUA_PLUGIN.manifest;
    const bundled = loadCurrentBundledPluginLocatorResult();
    const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult: {
      loadedPlugins: bundled.loadedPlugins.filter(plugin => manifest.id === plugin.pluginId)
        .map(plugin => ({ ...plugin, manifest: normalizePluginManifestV2(manifest) })),
      diagnosticsByPluginId: {},
    }, provenance: 'first_party' }));
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
      contributes, pluginIds: [manifest.id],
      resolveCurrentMachineId: () => 'repair-machine',
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'repair-server', machineId: 'repair-machine' }),
    } });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      expect(String(input)).toMatch(/^https:\/\/api\.github\.com\/repos\/trycua\/cua\/releases\?/);
      return new Response(null, { status: 429, headers: { 'x-ratelimit-remaining': '0' } });
    });
    vi.stubEnv('PATH', fixture.happyHomeDir);
    vi.stubEnv('GITHUB_TOKEN', undefined);
    try {
      const action = { pluginId: manifest.id, localId: 'install' };
      const actionsSettings = normalizeActionsSettingsV1({ v: 1, actions: {
        [formatQualifiedPluginActionId(action)]: { approvalRequiredSurfaces: ['cli'] },
      } });
      const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        invokeContributedAction: createCommittedContributedActionInvoker({
          acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
          requestCurrentIntent: async ({ fingerprint }) => ({ status: 'approved', fingerprint }),
        }),
      });
      const result = await executor.execute('action.invoke', { action, input: {} }, { surface: 'cli', actionsSettings });
      expect(fetch).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ ok: false, errorCode: 'plugin_managed_dependency_install_failed' });
      if (result.ok) throw new Error('Expected the install Action to fail');

      const { presentActionExecutionFailure } = await import(
        '../../../../../../ui/sources/sync/ops/actions/resolveActionExecutionFailureMessage'
      );
      expect(presentActionExecutionFailure(result).technicalDetails)
        .toContainEqual(expect.objectContaining({ key: 'causeCode', value: 'rate-limited' }));
    } finally {
      vi.unstubAllEnvs();
      fetch.mockRestore();
      await fixture.dispose();
    }
  });
});
