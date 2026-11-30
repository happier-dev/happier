import { resolveManifestTargetedContributions, type TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { expect, it, vi } from 'vitest';

import { createPluginAccountAvailabilityReaderStore } from './reader';

it('admits external operations once for concurrent target opens without acquiring the supplier execution declaration', async () => {
    const targetId = 'com.acme.channels';
    const supplierId = 'com.acme.supplier';
    const resultSchema = defineProtocolObject({ eligible: defineProtocolLiteral(true) }, { policy: 'closed' }).jsonSchema;
    const protocol = { id: 'acme.channels/completions', version: 1 };
    const target = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, version: '1.0.0', id: targetId, displayName: 'Channels', runtime: { apiVersion: 1 },
        contributes: { pluginContributionPoints: [{ id: 'completions', maxContributionsPerContributor: 1, protocols: [
            { ...protocol, operations: { complete: { required: true, input: { kind: 'contributorDefined' },
                resultSchema, action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' } } } },
        ] }] },
    });
    const supplier = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, version: '1.0.0', id: supplierId, displayName: 'Supplier', runtime: { apiVersion: 1 },
        contributes: {
            actions: [{ id: 'complete', title: 'Complete', scopes: ['global'], surfaces: ['plugin', 'ui'],
                placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' },
                inputSchema: { type: 'object' }, resultSchema }],
            targetedPluginContributions: [{ id: 'completion', target: { pluginId: targetId, pointId: 'completions' },
                protocol, operations: { complete: 'complete' } }],
        },
    });
    const { id, contributes } = supplier;
    const scoped: TargetedContributionManifestDeclaration['manifest'] = { id, contributes: {
        actions: contributes.actions, targetedPluginContributions: contributes.targetedPluginContributions,
        pluginContributionPoints: [], ui: { renderers: [] },
    } };
    const loadScope = vi.fn(async () => scoped);
    const scope = { serverId: 'srv-test', accountId: 'account-test' };
    const snapshot = { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] };
    const identity = (pluginId: string) => ({ pluginId, pluginVersion: '1.0.0', packageName: `@acme/${pluginId}`,
        displayName: pluginId, entriesById: {} });
    const loadFull = vi.fn(async () => ({ ...identity(supplierId), normalizedManifest: supplier }));
    const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [
        { ...identity(targetId), normalizedManifest: target },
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
    expect(loadScope).toHaveBeenCalledTimes(1);
    expect(loadFull).toHaveBeenCalledTimes(0);

    const readTarget = () => {
        const admitted = resolveManifestTargetedContributions(reader.readCurrentAccountTargetedDeclarations(targetId));
        expect(admitted.diagnosticsByPluginId).toEqual({});
        return admitted.read({ targetPluginId: targetId, pointId: 'completions', protocol });
    };
    expect(readTarget()?.contributions).toHaveLength(1);
    expect(reader.readCurrentAccountExecution(supplierId)).toMatchObject({
        kind: 'unavailable', code: 'plugin_ui_declaration_pending',
    });
    store.retire([supplierId]);
    expect(readTarget()?.contributions).toHaveLength(0);
    store.replace({ scope: { ...scope, accountId: 'different-account' }, snapshot });
    expect(reader.readCurrentAccountTargetedDeclarations(targetId)).toEqual([]);
    expect(loadFull).toHaveBeenCalledTimes(0);
});
