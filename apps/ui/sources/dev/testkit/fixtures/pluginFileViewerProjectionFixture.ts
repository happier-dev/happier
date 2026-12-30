import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';

import { createPluginDeclarativeModelFixture } from './pluginDeclarativeModelFixture';

/** What a computer answers for one installed plugin that shows matching files in a viewer of its own. */
export function createPluginFileViewerProjectionFixture(input: Readonly<{
    target: 'session' | 'project';
    serverIdentityId: string;
    machineId: string;
    relativePathPattern: string;
}>) {
    const pluginId = 'com.external.prices';
    const occurrenceId = `${pluginId}#1`;
    const executionOrigin = { serverIdentityId: input.serverIdentityId,
        materializationRef: { machineId: input.machineId, materializationId: `${pluginId}-installed`, pluginId } };
    const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'price-viewer',
        rendererId: 'price-renderer', container: 'detailsTab', target: { kind: input.target }, instancePolicy: 'singleton' });
    if (!binding) throw new Error('The viewer fixture must have an admitted destination');
    const viewerId = `openableContentViewer:${pluginId}:prices`;
    const placementId = `surfacePlacement:${pluginId}:price-viewer`;
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Prices', version: '1.0.0', enabled: true, occurrenceId,
            source: { kind: 'path', locator: `/plugins/${pluginId}` },
            sourceCustody: { kind: 'development', registeredRootId: `${pluginId}-root` }, declaresContributionPoints: false } },
        actionsById: {}, familiesById: { pluginUi: { family: 'pluginUi', entriesById: {
            [viewerId]: { id: viewerId, pluginId, occurrenceId, executionOrigin, contributionKind: 'openableContentViewer',
                descriptorId: 'prices', identity: { pluginId, localId: 'prices' },
                viewer: { contentClasses: ['binary'], relativePathPattern: input.relativePathPattern },
                destination: { pluginId, localId: 'price-viewer' } },
            [placementId]: { id: placementId, pluginId, occurrenceId, executionOrigin, contributionKind: 'surfacePlacement',
                descriptorId: 'price-viewer', binding, target: binding.target,
                renderer: { kind: 'declarative', contributionId: 'price-renderer', model: createPluginDeclarativeModelFixture({
                    pluginId, localId: 'price-renderer', occurrenceId,
                    document: { version: 1, root: { kind: 'text', text: 'Prices viewer mounted' } } }) },
                display: { developerFallback: 'Prices' }, availability: { state: 'available', reason: 'available', diagnostics: [] } },
        } } } });
    return { projection, placementId };
}
