import { expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { readAgentTargetReadinessV1 } from '@happier-dev/protocol/actions/executor/agents/agentBackendReadiness';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectMachineAgentsDetectResponse } from '@happier-dev/protocol';
import { resolveMachineAgentExecutionStateV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';

import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { buildReviewEngineInventory } from '@/session/actions/inventory/buildReviewEngineInventoryItems';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { buildCliCapabilityData } from '@/capabilities/probes/cliBase';
import { createProbeTempDir } from '@/capabilities/probes/agentModelsProbe.testkit';
import { observeCurrentAgentSessionFactory, requiresAgentSessionCli } from '@/agent/catalog/runtimeEntry';

import { CLAWPATCH_PLUGIN } from '../../../../../packages/plugins/review-slices/src/manifest';
import { detectCliSnapshotOnDaemonPath } from './cliSnapshot';

function reviewerContributions(pluginIds: readonly string[]) {
  // Exercise the current source declaration with the normal bundled activation locator.
  const bundled = loadCurrentBundledPluginLocatorResult();
  return createResolvedContributionRegistry(projectLoadedPluginContributes({
    loadResult: {
      loadedPlugins: bundled.loadedPlugins.filter(plugin => pluginIds.includes(plugin.pluginId))
        .map(plugin => plugin.pluginId === CLAWPATCH_PLUGIN.manifest.id
          ? { ...plugin, manifest: normalizePluginManifestV2(CLAWPATCH_PLUGIN.manifest) } : plugin),
      diagnosticsByPluginId: {},
    },
    provenance: 'first_party',
  }));
}

it('reports admitted execution-only reviewers without requiring a Session CLI', async () => {
  const home = await createProbeTempDir('happier-reviewer-inventory-');
  const pluginIds = [CLAWPATCH_PLUGIN.manifest.id, 'happier.review.roborev'];
  const fixture = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds, contributes: reviewerContributions(pluginIds) },
  });
  const agents = fixture.registry.contributes.agents;
  const names = agents.map(agent => agent.id);
  const environment = { HOME: home.dir, USERPROFILE: home.dir, HAPPIER_HOME_DIR: home.dir, PATH: '' };
  const request = { requestedCliNames: names, requestedTools: [], includeVersion: false } as const;
  try {
    expect(agents).toHaveLength(2);
    expect(Object.values(fixture.registry.pluginDiagnosticsByPluginId).flat()).toEqual([]);
    expect(agents.every(agent => agent.runtimeSpec == null)).toBe(true);
    expect(names.map(name => requiresAgentSessionCli(name, fixture.registry))).toEqual([true, true]);
    const snapshot = await detectCliSnapshotOnDaemonPath(request, undefined, environment, home.dir);
    const results = Object.fromEntries(names.map(name => [`cli.${name}`, {
      ok: true, data: buildCliCapabilityData({ request: { id: `cli.${name}` }, entry: snapshot.clis[name] }),
    }]));
    const inventory = projectMachineAgentsDetectResponse({
      agents: agents.map(agent => ({ agentId: agent.id, title: agent.id })),
      response: { protocolVersion: 1, results },
    });
    expect(inventory.items.map(item => ({ agentId: item.agentId, state: resolveMachineAgentExecutionStateV1(item) })))
      .toEqual(agents.map(agent => ({
        agentId: agent.id, state: agent.identity?.localId === 'clawpatch' ? 'notInstalled' : 'ready',
      })));
    const observations = await Promise.all(names.map(name => observeCurrentAgentSessionFactory(name, { registry: fixture.registry })));
    const requester = await detectCliSnapshotOnDaemonPath(request, {
      observations: Object.fromEntries(observations.map((observation, index) => [names[index]!, observation ? {
        nativeAuthenticationRequired: observation.nativeAuthenticationRequired,
      } : null])),
      isCurrent: () => observations.every(observation => observation?.isCurrent()),
    }, environment, home.dir);
    expect(requester.clis).toEqual(snapshot.clis);
    fixture.registry.retireConsumers();
    const retired = await detectCliSnapshotOnDaemonPath(request, undefined, environment, home.dir);
    expect(names.map(name => retired.clis[name]?.installed)).not.toContain(true);
    const missing = await detectCliSnapshotOnDaemonPath({ ...request, requestedCliNames: ['acme.missing/reviewer'] }, undefined, environment, home.dir);
    expect(missing.clis['acme.missing/reviewer']?.installed).not.toBe(true);
  } finally {
    await fixture.lease.release();
    await fixture.dispose();
    await home.cleanup();
  }
});

it.each([
  [CLAWPATCH_PLUGIN.manifest.id, 'clawpatch'],
  ['happier.review.deepsec', 'deepsec'],
])('offers setup in Review when the %s executable is missing', async (pluginId, localId) => {
  const home = await createProbeTempDir('happier-reviewer-setup-');
  const fixture = await createAdmittedPluginRuntimeFixture({
    happyHomeDir: home.dir, controller: pluginReloadController,
    runtimeOptions: { pluginIds: [pluginId], contributes: reviewerContributions([pluginId]) },
  });
  const agent = fixture.registry.contributes.agents.find(candidate => candidate.identity?.localId === localId)!;
  try {
    expect(agent).toBeDefined();
    const environment = { HOME: home.dir, USERPROFILE: home.dir, HAPPIER_HOME_DIR: home.dir, PATH: '' };
    const capabilityId = `cli.${agent.id}` as const;
    const executor = createActionExecutor({
      reviewEnginesList: query => buildReviewEngineInventory({
        ...query,
        acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: [] } },
        registrySnapshot: fixture.registry.contributes,
        readReadiness: targets => readAgentTargetReadinessV1({
          machinesAgentsList: async () => {
            const snapshot = await detectCliSnapshotOnDaemonPath({
              requestedCliNames: [agent.id], requestedTools: [], includeVersion: false,
            }, undefined, environment, home.dir);
            return projectMachineAgentsDetectResponse({
              agents: [{ agentId: agent.id, title: localId }],
              response: { protocolVersion: 1, results: { [capabilityId]: {
                ok: true, data: buildCliCapabilityData({ request: { id: capabilityId }, entry: snapshot.clis[agent.id] }),
              } } },
            });
          },
        }, 'review-machine', targets.map(parseBackendTargetKeyV2), {}),
      }),
    });
    const result = await executor.execute('review.engines.list', {
      machineId: 'review-machine', sessionId: null, engineIds: [agent.id], includeDisabled: true,
    }, { surface: 'ui', authority: 'present_user' });
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true, result: { items: [{
        engineId: agent.id, enabled: false, available: false, readiness: 'notInstalled', unavailableCode: 'notInstalled',
      }] },
    });
  } finally {
    await fixture.lease.release();
    await fixture.dispose();
    await home.cleanup();
  }
});
