import { expect, it } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { projectLoadedPluginContributes } from './fullProjection';
import { createResolvedContributionRegistry } from './createResolvedContributionRegistry';
import { buildPluginProjectionV2 } from './projection/v2';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import { DeploymentTargetPreparationBaseV1ProtocolSchema, DeploymentTargetRoleInputProtocolSchemasV1,
    DeploymentTargetRoleResultV1ProtocolSchema, deploymentTargetRoleWithNativeSelectorV1 } from '@happier-dev/protocol/plugins/contributions/v2';

it('indexes managed data resource backing Actions and mutations through the same target role owner', () => {
    const pluginId = 'com.example.data';
    const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
    const manifest = normalizePluginManifestV2({ schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Data target',
        entrypoints: { daemon: './daemon.mjs' }, contributes: {
            deploymentTargets: [{ id: 'data', role: 'data', targetKind: 'database', title: 'Data', icon: 'server-outline',
                targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed, dataV1: { database: { engineId: 'postgresql' }, projects: {
                    list: 'projects', listAction: 'list-projects', provision: 'provision',
                } } }],
            resources: [{ id: 'projects', source: 'dynamic', scope: 'surface', kind: 'config', contentType: 'application/json' }],
            actions: ([['list-projects', 'projects.list'], ['provision', 'projects.provision']] as const).map(([id, role]) => ({ id, title: id, scopes: ['global'], surfaces: ['plugin'],
                execution: { target: 'daemon' }, inputSchema: deploymentTargetRoleWithNativeSelectorV1(
                    DeploymentTargetRoleInputProtocolSchemasV1[role].jsonSchema, closed),
                resultSchema: closed, dangerLevel: id === 'list-projects' ? 'safe' : 'writesLocal', readOnly: id === 'list-projects' })),
        } });
    const loaded: LoadedPlugin = { pluginId, pluginRootPath: '/plugins/data', manifestPath: '/plugins/data/plugin.json',
        daemonEntryPath: '/plugins/data/daemon.mjs', devDaemonEntryPath: null,
        sourceSpec: { kind: 'package', locator: pluginId, trustPolicy: 'local_trusted', installPolicy: 'copy' }, manifest };
    const inputs = projectLoadedPluginContributes({ loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'external' });
    const registry = createResolvedContributionRegistry({ ...inputs, occurrenceIdsByPluginId: { [pluginId]: createPluginRuntimeOccurrenceId(pluginId) } });
    expect(registry.actions.filter(action => action.pluginId === pluginId).map(action => ({
        id: action.identity?.localId, roles: action.admittedTarget?.deploymentTargetRoles,
    }))).toEqual([
        { id: 'list-projects', roles: [{ targetLocalId: 'data', targetKind: 'database', role: 'projects.list' }] },
        { id: 'provision', roles: [{ targetLocalId: 'data', targetKind: 'database', role: 'projects.provision' }] },
    ]);
    expect(buildPluginProjectionV2({ registry, generation: 1 }).familiesById).toMatchObject({
        deploymentTargets: { entriesById: { [`${pluginId}/data`]: {
            definition: { dataV1: { database: { engineId: 'postgresql' } } },
        } } },
    });
});

it('projects an admitted external runtime target and withdraws it with its supplying occurrence', () => {
    const pluginId = 'com.example.deploy';
    const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
    const definition = { id: 'runtime', role: 'runtime', targetKind: 'example', title: 'Example runtime', icon: 'server-outline',
        targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed,
        actions: { inspect: 'inspect', link: 'link', deploy: 'deploy', observe: 'observe' } };
    const legacyDefinition = { ...definition, actions: { ...definition.actions,
        previews: { read: 'legacy-preview-read', remove: 'legacy-preview-remove' } } };
    const manifest = normalizePluginManifestV2({ schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Example target',
        entrypoints: { daemon: './daemon.mjs' }, contributes: { deploymentTargets: [legacyDefinition],
            actions: (['inspect', 'link', 'deploy', 'observe', 'legacy-preview-read', 'legacy-preview-remove'] as const).map(id => ({ id, title: id, scopes: ['global'], surfaces: ['plugin'],
                execution: { target: 'daemon' }, inputSchema: id === 'legacy-preview-read' || id === 'legacy-preview-remove' ? closed
                    : deploymentTargetRoleWithNativeSelectorV1(id === 'inspect' || id === 'link'
                        ? DeploymentTargetPreparationBaseV1ProtocolSchema.jsonSchema
                        : DeploymentTargetRoleInputProtocolSchemasV1[id].jsonSchema, closed),
                resultSchema: id === 'deploy' || id === 'observe' ? DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema : closed,
                dangerLevel: id === 'inspect' || id === 'observe' || id === 'legacy-preview-read' ? 'safe' : 'writesLocal' })) } });
    const loaded: LoadedPlugin = { pluginId, pluginRootPath: '/plugins/example', manifestPath: '/plugins/example/plugin.json',
        daemonEntryPath: '/plugins/example/daemon.mjs', devDaemonEntryPath: null,
        sourceSpec: { kind: 'package', locator: pluginId, trustPolicy: 'local_trusted', installPolicy: 'copy' }, manifest };
    const inputs = projectLoadedPluginContributes({ loadResult: { loadedPlugins: [loaded], diagnosticsByPluginId: {} }, provenance: 'external' });
    const occurrenceId = createPluginRuntimeOccurrenceId(pluginId);
    const registry = createResolvedContributionRegistry({ ...inputs, occurrenceIdsByPluginId: { [pluginId]: occurrenceId } });
    expect(registry.actions.find(action => action.identity?.localId === 'legacy-preview-read')).toBeDefined();
    expect(registry.actions.find(action => action.identity?.localId === 'legacy-preview-read')?.admittedTarget?.deploymentTargetRoles ?? [])
        .toEqual([]);
    const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({ registry, generation: 1 }));
    expect(projection.familiesById.deploymentTargets?.entriesById[`${pluginId}/runtime`]?.definition)
        .not.toHaveProperty('actions.previews');
    expect(projection.familiesById).toMatchObject({ deploymentTargets: { family: 'deploymentTargets', entriesById: {
        [`${pluginId}/runtime`]: { pluginId, pluginVersion: '1.0.0', occurrenceId, definition },
    } } });
    expect(buildPluginProjectionV2({ registry: createResolvedContributionRegistry({ ...inputs, occurrenceIdsByPluginId: {} }), generation: 2 }).familiesById)
        .toMatchObject({ deploymentTargets: { entriesById: {} } });
});
