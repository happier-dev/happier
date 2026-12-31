import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { activate, manifest } from '../../../../../../../packages/plugins/design/src/manifest';
import { DESIGN_ACTION_IDS } from '../../../../../../../packages/plugins/design/src/actions/designActionIds';
import {
    createCommittedContributedActionInvoker,
    createCommittedContributedActionSchemaReader,
    projectDaemonContributedActionDefinition,
} from './createCommittedContributedActionDeps';

it('leaves picture picking out of agent, CLI and MCP discovery and execution', async () => {
    const action = { pluginId: manifest.id, localId: DESIGN_ACTION_IDS.builtAddPicture };
    const id = formatQualifiedPluginActionId(action);
    const listId = formatQualifiedPluginActionId({ pluginId: manifest.id, localId: DESIGN_ACTION_IDS.builtList });
    const files = Object.fromEntries(await Promise.all([
        ...(manifest.contributes?.resources ?? []).flatMap(resource => resource.source !== 'dynamic' && typeof resource.path === 'string' ? [resource.path] : []),
        'src/registry/illustrations.json',
    ].map(async path => [path, await readFile(resolve(import.meta.dirname, '../../../../../../../packages/plugins/design', path))] as const)));
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        // The loader and admission use the real Action declaration. The entry
        // fixture points the loader to the real SDK activation imported above.
        plugins: [{ manifest: { ...manifest, contributes: { ...manifest.contributes, workflows: [] } },
            files: { ...files, '.happier-plugin-build/daemon.js': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate }) }],
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external',
            }));
        },
    });
    onTestFinished(() => fixture.dispose());
    const portable = PluginPortableReleaseManifestV1Schema.parse(manifest);
    const definitions = portable.contributes.actions.map(declaration => projectDaemonContributedActionDefinition(portable, declaration));
    const listDefinitions = (selection?: { id?: string }) =>
        definitions.filter(definition => !selection?.id || selection.id === definition.id);
    expect(listDefinitions({ id })).toEqual([expect.objectContaining({ id })]);
    const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        listContributedActionDefinitions: listDefinitions,
        readContributedActionSchemas: createCommittedContributedActionSchemaReader(listDefinitions),
        invokeContributedAction: createCommittedContributedActionInvoker({
            acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
        }),
    });

    const input = {
        designArtifactRef: { kind: 'artifact', serverId: 'home', artifactId: 'design' },
        requestId: '11111111-1111-4111-8111-111111111111',
        pickedPicture: { width: 1, height: 1, mime: 'image/png', data: 'cGljdHVyZQ==' },
        reference: { kind: 'saved', number: 1, viewId: 'view' },
    };
    for (const surface of ['agent', 'cli', 'mcp'] as const) {
        expect(await executor.execute('action.spec.search', { query: id, limit: null }, { surface }), surface)
            .toMatchObject({ ok: true, result: { actionSpecs: expect.not.arrayContaining([expect.objectContaining({ id })]) } });
        expect(await executor.execute('action.spec.get', { id: listId }, { surface }), surface)
            .toMatchObject({ ok: true, result: { actionSpec: { id: listId } } });
        expect(await executor.execute('action.spec.get', { id }, { surface }), surface).toMatchObject({ ok: false });
        const outcome = await executor.execute('action.invoke', { action, input }, { surface });
        expect(outcome, JSON.stringify({ surface, outcome })).toMatchObject({ ok: false,
            errorCode: expect.stringMatching(/^(present_user_required|plugin_action_unavailable|plugin_action_surface_unavailable)$/) });
    }
});
