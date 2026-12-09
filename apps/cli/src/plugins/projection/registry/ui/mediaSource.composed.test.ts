import { createActionExecutor } from '@happier-dev/protocol/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { pluginMediaSourcePresentationId } from '@happier-dev/protocol/plugins/contributions/media-source';
import {
    definePlugin,
    PluginMediaSourceAcquireInputV1Schema,
    PluginMediaSourceAcquireResultV1Schema,
    PluginMediaSourceSearchInputV1Schema,
    PluginMediaSourceSearchResultV1Schema,
} from '@happier-dev/plugin-sdk';
import { expect, it } from 'vitest';

import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { buildPluginProjectionV2 } from '../projection/v2';
import { projectPluginUiDeclarationEntries } from './projection';

it('projects an authored media source and acquires the referenced result through its admitted Actions', async () => {
    const plugin = definePlugin({
        id: 'acme.media-fixture',
        version: '1.0.0',
        entrypoints: { daemon: './daemon.mjs' },
        mediaSource: { images: { kinds: ['gif', 'sticker'], search: 'search', acquire: 'acquire' } },
        actions: {
            search: {
                title: 'Search images', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                inputSchema: PluginMediaSourceSearchInputV1Schema, resultSchema: PluginMediaSourceSearchResultV1Schema,
                run(input) {
                    if (input.kind !== 'gif' || input.query !== 'cat' || input.filters?.animated !== true || input.cursor !== 'first') {
                        return { kind: 'refused' as const, code: 'invalid_fixture_query' };
                    }
                    return { kind: 'results' as const, items: [{ itemRef: 'gif:42', label: 'Cat' }], nextCursor: 'second' };
                },
            },
            acquire: {
                title: 'Acquire image', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                inputSchema: PluginMediaSourceAcquireInputV1Schema, resultSchema: PluginMediaSourceAcquireResultV1Schema,
                run(input) {
                    if (input.itemRef !== 'gif:42') return { kind: 'refused' as const, code: 'expired_item' };
                    return {
                        kind: 'link' as const, url: 'https://media.example.test/cat.gif',
                        rights: { label: 'Public domain' }, credit: { text: 'Example Media' },
                    };
                },
            },
        },
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{
            manifest: plugin.manifest,
            files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: module => ({ ...module, ...plugin }),
        }],
        async resolveContributes(happyHomeDir) {
            const loadResult = await loadInstalledPlugins({ happyHomeDir });
            return createResolvedContributionRegistry(projectLoadedPluginContributes({ loadResult, provenance: 'external' }));
        },
    });
    try {
        const sourceId = pluginMediaSourcePresentationId(plugin.manifest.id, 'images');
        const projection = PluginProjectionV2Schema.parse(buildPluginProjectionV2({
            registry: fixture.registry.contributes, generation: fixture.registry.generation,
        }));
        const source = projection.familiesById.pluginUi?.entriesById[sourceId];
        if (!source || !('mediaSource' in source)) throw new Error('Expected the projected media source');
        expect(source.mediaSource.kinds).toEqual(['gif', 'sticker']);
        expect(projectPluginUiDeclarationEntries(fixture.registry.contributes)[sourceId]).toEqual({
            id: source.id, pluginId: source.pluginId, contributionKind: 'mediaSource', mediaSource: source.mediaSource,
        });
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            invokeContributedAction: createCommittedContributedActionInvoker({
                acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
            }),
        });
        const search = await executor.execute(ACTION_INVOKE_ACTION_ID_V1, {
            action: { pluginId: source.pluginId, localId: source.mediaSource.search },
            input: { kind: 'gif', query: 'cat', filters: { animated: true }, cursor: 'first' },
        }, { surface: 'ui' });
        expect(search).toMatchObject({ ok: true, result: { kind: 'results', nextCursor: 'second' } });
        const result = search.ok ? PluginMediaSourceSearchResultV1Schema.parse(search.result) : null;
        if (result?.kind !== 'results') throw new Error('Expected a media search result');
        const acquire = { pluginId: source.pluginId, localId: source.mediaSource.acquire };
        expect(await executor.execute(ACTION_INVOKE_ACTION_ID_V1, {
            action: acquire, input: { itemRef: result.items[0]!.itemRef },
        }, { surface: 'ui' })).toEqual({
            ok: true, result: { kind: 'link', url: 'https://media.example.test/cat.gif',
                rights: { label: 'Public domain' }, credit: { text: 'Example Media' } },
        });
        expect(await executor.execute(ACTION_INVOKE_ACTION_ID_V1, {
            action: acquire, input: { itemRef: 'gone' },
        }, { surface: 'ui' })).toEqual({ ok: true, result: { kind: 'refused', code: 'expired_item' } });
    } finally {
        await fixture.dispose();
    }
});
