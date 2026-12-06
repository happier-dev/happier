import { resolveManifestTargetedContributions } from '@happier-dev/cli-common/plugins/registration';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { expect, it, vi } from 'vitest';

import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { createPluginAccountAvailabilityReaderStore } from './reader';
import type { PluginHostBundledUiTargetedDeclaration } from './bundledPluginUiArtifactInventory';

it('keeps the mounted target declaration unloaded when its packaged inventory has no target points', async () => {
    const pluginId = 'com.acme.no-points';
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, version: '1.0.0', id: pluginId, displayName: 'No points', runtime: { apiVersion: 1 },
        contributes: {},
    });
    const identity = { pluginId, pluginVersion: '1.0.0', packageName: '@acme/no-points',
        displayName: 'No points', entriesById: {} };
    const loadDeclaration = vi.fn(async () => ({ ...identity, normalizedManifest: manifest }));
    const scope = { serverId: 'srv-test', accountId: 'account-test' };
    const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [{
        ...identity, presentationManifest: manifest, loadDeclaration, targetedPluginIds: [],
        declaredExecution: { daemonActions: false, contributionPoints: false },
    }] });
    store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = store.bind(scope);

    await reader.ensureAccountTargetDeclarations(pluginId, { targetedOnly: true });

    expect(reader.readCurrentAccountTargetedDeclarations(pluginId)).toEqual([]);
    expect(loadDeclaration).not.toHaveBeenCalled();
    expect(await reader.ensureCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available', manifest });
    expect(loadDeclaration).toHaveBeenCalledTimes(1);
});

it('resolves target points, renderers and operations without acquiring execution declarations', async () => {
    const targetId = 'com.acme.channels';
    const supplierId = 'com.acme.supplier';
    const resultSchema = defineProtocolObject({ eligible: defineProtocolLiteral(true) }, { policy: 'closed' }).jsonSchema;
    const protocol = { id: 'acme.channels/completions', version: 1 };
    const target = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, version: '1.0.0', id: targetId, displayName: 'Channels', runtime: { apiVersion: 1 },
        contributes: { pluginContributionPoints: [{ id: 'completions', maxContributionsPerContributor: 1, protocols: [
            { ...protocol, operations: { complete: { required: true, input: { kind: 'contributorDefined' },
                resultSchema, action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' } } },
                surfaces: { detail: { required: true, presentation: 'content', inputSchema: resultSchema } } },
        ] }] },
    });
    const supplier = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, version: '1.0.0', id: supplierId, displayName: 'Supplier', runtime: { apiVersion: 1 },
        contributes: {
            actions: [{ id: 'complete', title: 'Complete', scopes: ['global'], surfaces: ['plugin', 'ui'],
                placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' },
                inputSchema: { type: 'object' }, resultSchema }],
            targetedPluginContributions: [{ id: 'completion', target: { pluginId: targetId, pointId: 'completions' },
                protocol, operations: { complete: 'complete' }, surfaces: { detail: { renderer: 'detail', fallbackRenderers: ['fallback'] } } }],
            ui: { renderers: [
                { id: 'detail', kind: 'reactNative', artifact: 'detail-bundle' },
                { id: 'fallback', kind: 'declarative', root: { kind: 'text', text: 'No detail' } },
            ] },
        },
    });
    const { id, contributes } = supplier;
    const rendererEntriesById = projectPluginPortableUiDeclarationsV1(supplier);
    const scoped: PluginHostBundledUiTargetedDeclaration = { id, rendererEntriesById, contributes: {
        actions: contributes.actions, targetedPluginContributions: contributes.targetedPluginContributions,
        pluginContributionPoints: [], ui: { renderers: contributes.ui.renderers },
    } };
    const loadScope = vi.fn(async () => scoped);
    const loadTargetScope = vi.fn(async (): Promise<PluginHostBundledUiTargetedDeclaration> => ({
        id: targetId, contributes: { pluginContributionPoints: target.contributes.pluginContributionPoints,
            actions: [], targetedPluginContributions: [], ui: { renderers: [] } },
    }));
    const scope = { serverId: 'srv-test', accountId: 'account-test' };
    const snapshot = { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] };
    const identity = (pluginId: string) => ({ pluginId, pluginVersion: '1.0.0', packageName: `@acme/${pluginId}`,
        displayName: pluginId, entriesById: {} });
    const loadFull = vi.fn(async () => ({ ...identity(supplierId), normalizedManifest: supplier }));
    const loadFullTarget = vi.fn(async () => ({ ...identity(targetId), normalizedManifest: target }));
    const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [
        { ...identity(targetId), presentationManifest: { ...target, contributes: { ...target.contributes,
            pluginContributionPoints: [] } }, loadDeclaration: loadFullTarget,
            loadTargetedDeclarations: { [targetId]: loadTargetScope } },
        { ...identity(supplierId), presentationManifest: { ...supplier, contributes: { ...contributes,
            actions: [], targetedPluginContributions: [] } }, targetedPluginIds: [targetId],
            loadDeclaration: loadFull, loadTargetedDeclarations: { [targetId]: loadScope } },
    ] });
    store.replace({ scope, snapshot });
    const reader = store.bind(scope);
    await Promise.all([
        reader.ensureAccountTargetDeclarations(targetId, { targetedOnly: true }),
        reader.ensureAccountTargetDeclarations(targetId, { targetedOnly: true }),
    ]);
    expect(loadTargetScope).toHaveBeenCalledTimes(1);
    expect(loadFullTarget).toHaveBeenCalledTimes(0);
    expect(loadScope).toHaveBeenCalledTimes(1);
    expect(loadFull).toHaveBeenCalledTimes(0);

    const readTarget = () => {
        const admitted = resolveManifestTargetedContributions(reader.readCurrentAccountTargetedDeclarations(targetId));
        expect(admitted.diagnosticsByPluginId).toEqual({});
        return admitted.read({ targetPluginId: targetId, pointId: 'completions', protocol });
    };
    expect(readTarget()?.contributions).toHaveLength(1);
    expect(readTarget()?.contributions[0]?.surfaces[0]?.rendererChain.map(renderer => renderer.identity.localId))
        .toEqual(['detail', 'fallback']);
    expect(reader.readCurrentAccountTargetedRendererSupplier(targetId, supplierId)?.rendererEntriesById)
        .toEqual(rendererEntriesById);
    expect(reader.readCurrentAccountTargetedRendererSupplier('com.acme.other', supplierId)).toBeNull();
    expect(reader.readCurrentAccountExecution(targetId)).toMatchObject({
        kind: 'unavailable', code: 'plugin_ui_declaration_pending',
    });
    expect(reader.readCurrentAccountExecution(supplierId)).toMatchObject({
        kind: 'unavailable', code: 'plugin_ui_declaration_pending',
    });
    store.retire([supplierId]);
    expect(readTarget()?.contributions).toHaveLength(0);
    expect(reader.readCurrentAccountTargetedRendererSupplier(targetId, supplierId)).toBeNull();
    store.replace({ scope: { ...scope, accountId: 'different-account' }, snapshot });
    expect(reader.readCurrentAccountTargetedDeclarations(targetId)).toEqual([]);
    expect(loadFull).toHaveBeenCalledTimes(0);
});
