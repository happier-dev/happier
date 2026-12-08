import { resolveManifestTargetedContributions } from '@happier-dev/cli-common/plugins/registration';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import {
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentsListActionInputV1Schema,
    PluginAvailabilityMaterializationsReadActionInputV1Schema,
    PluginPortableReleaseManifestV1Schema,
    type PluginAccountPluginIntentV1,
} from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { afterEach, beforeAll, expect, it } from 'vitest';

import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { createActivePluginAccountAvailabilityProjectionHydrator } from '@/sync/api/plugins/availability/pluginAvailabilityProjection';

import type { PluginHostBundledUiTargetedDeclaration } from './bundledPluginUiArtifactInventory';
import { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } from './projection';
import { refreshPluginAccountAvailabilityProjection } from './refreshProjection';

const scope = { serverId: 'srv-target-suppliers', accountId: 'account-target-suppliers' } as const;
const targetId = 'com.acme.triage';
const supplierId = 'com.acme.telemetry';
const unrelatedId = 'com.acme.unrelated';
const protocol = { id: 'acme.triage/sources', version: 1 };
const resultSchema = defineProtocolObject({ eligible: defineProtocolLiteral(true) }, { policy: 'closed' }).jsonSchema;
const target = PluginPortableReleaseManifestV1Schema.parse({
    schemaVersion: 2, version: '1.0.0', id: targetId, displayName: 'Triage', runtime: { apiVersion: 1 },
    contributes: { pluginContributionPoints: [{ id: 'sources', maxContributionsPerContributor: 1, protocols: [
        { ...protocol, operations: { scan: { required: true, input: { kind: 'contributorDefined' },
            resultSchema, action: { surfaces: ['plugin', 'ui'], dangerLevel: 'safe' } } } },
    ] }] },
});
const supplier = PluginPortableReleaseManifestV1Schema.parse({
    schemaVersion: 2, version: '1.0.0', id: supplierId, displayName: 'Telemetry', runtime: { apiVersion: 1 },
    contributes: {
        actions: [{ id: 'scan', title: 'Scan', scopes: ['global'], surfaces: ['plugin', 'ui'],
            placementBindings: [], dangerLevel: 'safe', execution: { target: 'daemon' },
            inputSchema: { type: 'object' }, resultSchema }],
        targetedPluginContributions: [{ id: 'exceptions', target: { pluginId: targetId, pointId: 'sources' },
            protocol, operations: { scan: 'scan' } }],
    },
});
const identity = (pluginId: string) => ({ pluginId, pluginVersion: '1.0.0', packageName: `@acme/${pluginId}`,
    displayName: pluginId, entriesById: {} });

beforeAll(() => {
    const scoped: PluginHostBundledUiTargetedDeclaration = { id: supplierId,
        rendererEntriesById: projectPluginPortableUiDeclarationsV1(supplier), contributes: {
            actions: supplier.contributes.actions, targetedPluginContributions: supplier.contributes.targetedPluginContributions,
            pluginContributionPoints: [], ui: { renderers: [] } } };
    const targetScope: PluginHostBundledUiTargetedDeclaration = { id: targetId, contributes: {
        pluginContributionPoints: target.contributes.pluginContributionPoints,
        actions: [], targetedPluginContributions: [], ui: { renderers: [] } } };
    installBundledPluginUiDeclarationsForTests([
        { ...identity(targetId), presentationManifest: { ...target, contributes: { ...target.contributes, pluginContributionPoints: [] } },
            loadDeclaration: async () => ({ ...identity(targetId), normalizedManifest: target }),
            loadTargetedDeclarations: { [targetId]: async () => targetScope } },
        { ...identity(supplierId), presentationManifest: { ...supplier, contributes: { ...supplier.contributes,
            actions: [], targetedPluginContributions: [] } }, targetedPluginIds: [targetId],
            loadDeclaration: async () => ({ ...identity(supplierId), normalizedManifest: supplier }),
            loadTargetedDeclarations: { [targetId]: async () => scoped } },
        { ...identity(unrelatedId), targetedPluginIds: ['com.acme.elsewhere'] },
    ]);
});

afterEach(() => {
    clearPluginAccountAvailabilityProjection();
});

/** The Home is the system boundary; hydration, the named-demand owner and admission stay real. */
function createHome(intents: Readonly<Record<string, PluginAccountPluginIntentV1 | null>>) {
    const namedIntentReads: (readonly string[])[] = [];
    const request = async (path: string, init?: RequestInit): Promise<Response> => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const respond = (value: unknown) => new Response(JSON.stringify(value), { status: 200,
            headers: { 'Content-Type': 'application/json' } });
        if (new URL(path, 'https://home.test').pathname
            === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
            PluginAvailabilityMaterializationsReadActionInputV1Schema.parse(body);
            return respond({ availabilityCursor: 1, snapshots: [], releases: [], inventoryComplete: true });
        }
        if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
            const named = PluginAvailabilityIntentsListActionInputV1Schema.parse(body).pluginIds ?? [];
            namedIntentReads.push([...named]);
            return respond({ availabilityCursor: 1, failedPluginIds: [], pluginIds: named, nextCursor: null,
                intentReads: named.map(pluginId => ({ pluginId, response: { availabilityCursor: 1,
                    hostingCapability: { enabled: false }, intent: intents[pluginId] ?? null, release: null,
                    packageAssets: [], uiArtifacts: [] } })) });
        }
        throw new Error(`Unexpected Availability path: ${path}`);
    };
    const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
        captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
        getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
        captureRequestAuthority: async () => ({ request }),
    });
    return { hydrator, namedIntentReads };
}

async function mountedTargetContributors() {
    const reader = readPluginAccountAvailability(scope);
    await reader.ensureAccountTargetDeclarations(targetId, { targetedOnly: true });
    return resolveManifestTargetedContributions(reader.readCurrentAccountTargetedDeclarations(targetId))
        .read({ targetPluginId: targetId, pointId: 'sources', protocol })?.contributions
        .map(row => row.contributor.pluginId) ?? [];
}

it('reads the bundled suppliers of a named target so a cold mounted route admits their contributions', async () => {
    const home = createHome({});

    await refreshPluginAccountAvailabilityProjection(home.hydrator, { pluginIds: [targetId], onlyPending: true });

    expect(home.namedIntentReads).toEqual([[supplierId, targetId]]);
    expect(await mountedTargetContributors()).toEqual([supplierId]);
});

it('keeps a disabled supplier out of the named target', async () => {
    const home = createHome({ [supplierId]: { pluginId: supplierId, desiredVersion: null, enabled: false,
        offlineUiHosting: 'disabled', writableCollections: [], revision: '1' } });

    await refreshPluginAccountAvailabilityProjection(home.hydrator, { pluginIds: [targetId], onlyPending: true });

    expect(home.namedIntentReads).toEqual([[supplierId, targetId]]);
    expect(await mountedTargetContributors()).toEqual([]);
});
