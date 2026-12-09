import * as React from 'react';
import { Text } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { admitPluginListFilterFieldV1 } from '@happier-dev/plugin-sdk/ui';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityCollectionWritersClaimActionInputV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1,
    PluginCollectionContractReadRequestV1Schema, isPluginCollectionSchemaWideningV1,
    normalizePluginAccountCollectionContractV1, resolvePluginCollectionContractReadPlanV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { sync } from '@/sync/sync';
import { storage } from '@/sync/domains/state/storage';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { installPortableAccountPluginForTest } from '@/dev/testkit/harness/portableAccountPlugin';
import { createPluginUiAccountStorageScope } from './pluginUiDataClient';
import { ServiceColumnResources, useServiceColumnValue } from '@/components/projects/deployments/ServiceColumnResources';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-telemetry/manifest';
import { TELEMETRY_OPEN_ISSUES_FIELD } from '@happier-dev/plugins-telemetry/capture-views';
import { activate } from '../../../../../../../packages/plugins/telemetry/src/exceptions/accountRuntime';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => import('@/dev/testkit/mocks/bundledPluginUiAssets'));
installDisconnectedServerSocketBoundary();

const pluginId = PLUGIN_MANIFEST.id;
const currentManifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
const currentDeclaration = currentManifest.contributes.accountCollections!.find(candidate =>
    candidate.id === 'exception-issues')!;
const historicalSchema = currentDeclaration.schema;
if (!historicalSchema || typeof historicalSchema !== 'object' || !('properties' in historicalSchema)) {
    throw new Error('Expected the authored Telemetry object contract');
}
const { assigneeIds: _assignees, trackerLink: _tracker, teamGrantFailure: _grant, ...historicalProperties } = historicalSchema.properties as Record<string, unknown>;
const historicalManifest = PluginPortableReleaseManifestV1Schema.parse({ ...currentManifest, contributes: { ...currentManifest.contributes,
    accountCollections: [{ ...currentDeclaration, schema: { ...historicalSchema, properties: historicalProperties } }] } });
const normalize = (manifest: typeof currentManifest) => normalizePluginAccountCollectionContractV1({ pluginId,
    contribution: manifest.contributes.accountCollections![0]! });
const currentContract = normalize(currentManifest);
const historicalContract = normalize(historicalManifest);
const refOf = ({ pluginId, collectionId, schemaVersion, contractDigest }: typeof currentContract) =>
    ({ pluginId, collectionId, schemaVersion, contractDigest });
const claimPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim'];
const environmentId = 'checkout';
const issue = { id: 'existing-issue', environmentId, fingerprint: 'synthetic', title: 'Checkout failed', status: 'open',
    count: 2, firstSeenAtMs: 1, lastSeenAtMs: 2, asOfMs: 2, createdAtMs: 1, updatedAtMs: 2 };
const admittedField = admitPluginListFilterFieldV1({ pluginId, factKeys: new Set(), field: TELEMETRY_OPEN_ISSUES_FIELD });
if (admittedField.kind !== 'admitted') throw new Error('The authored Open Issues field must be available');
const { field } = admittedField;

function OpenIssues() {
    const count = useServiceColumnValue({ environmentId, collectorMachineId: null, pluginId, field });
    return <Text>{`Open issues ${count?.value ?? '—'}`}</Text>;
}

function publishBundle(manifest: typeof currentManifest) {
    return installBundledPluginUiDeclarationsForTests([{ pluginId, pluginVersion: manifest.version, displayName: 'Telemetry',
        packageName: '@happier-dev/plugins-telemetry', normalizedManifest: manifest, artifactGraphs: [], entriesById: {},
        collectionContracts: [refOf(normalize(manifest))] }]);
}

async function serveStoredIssues(options: Readonly<{ currentWriter: typeof currentContract; heldContracts: readonly (typeof currentContract)[] }>) {
    const stored = new Map(options.heldContracts.map(contract => [contract.contractDigest, contract]));
    let writer = options.currentWriter;
    let availabilityCursor = 5;
    let claims = 0;
    const intent = () => ({ pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled',
        writableCollections: [refOf(writer)], revision: String(availabilityCursor) });
    const encoded = encodePluginCollectionLogicalValueV1({ contract: historicalContract, writePolicy: null,
        isValidLogicalValue: (value): value is typeof issue => value.id === issue.id, value: issue,
        encryptionMode: 'plain', material: null, randomBytes: length => new Uint8Array(length) });
    if (encoded.status !== 'encoded') throw new Error('Expected a retained issue encoded by the pre-F18a contract');
    const row = { rowId: issue.id, revision: 1, content: encoded.content, projection: encoded.projection };
    const home = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://telemetry-issue-adoption.test', accountId: 'owner',
        accountMode: 'plain', encryptionCurrentness: () => createPlainAccountEncryptionCurrentnessFixture() }], route: request => {
        switch (request.path) {
            case '/v1/features':
                return Response.json(FeaturesResponseSchema.parse({ features: {},
                    capabilities: { accountStoredContentCompatibility: { v: 1, minimumProtocolVersion: 2,
                        currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } },
                }));
            case PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']:
                return Response.json({ availabilityCursor, snapshots: [], inventoryComplete: true, releases: [] });
            case PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']:
                return Response.json({ availabilityCursor, pluginIds: [pluginId], failedPluginIds: [], intentReads: [{ pluginId, response: {
                    availabilityCursor, hostingCapability: { enabled: false }, intent: intent(), release: null, uiArtifacts: [], packageAssets: [],
                } }] });
            case claimPath: {
                ++claims;
                const input = PluginAvailabilityCollectionWritersClaimActionInputV1Schema.parse(request.body);
                expect(input).toEqual({ pluginId, manifestDigestSha256: computePluginManifestDigestV2(currentManifest) });
                if (!isPluginCollectionSchemaWideningV1({ source: writer, target: currentContract })) {
                    return Response.json({ error: 'plugin_collection_contract_conflict' }, { status: 409 });
                }
                writer = currentContract;
                stored.set(writer.contractDigest, writer);
                ++availabilityCursor;
                return Response.json({ intent: intent() });
            }
            case PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1:
            case PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1: {
                const contractRead = request.path === PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1;
                const requested = contractRead ? PluginCollectionContractReadRequestV1Schema.parse(request.body).ref
                    : (request.body as { readerContext: ReturnType<typeof refOf> }).readerContext;
                const reader = stored.get(requested.contractDigest);
                if (!reader || !resolvePluginCollectionContractReadPlanV1({ currentWriter: writer, requested: reader })) {
                    return Response.json({ error: 'collection_update_required' }, { status: 409 });
                }
                return contractRead ? Response.json({ access: reader === writer ? 'writable' : 'readOnly', contract: reader })
                    : Response.json({ rows: [row], changeCursor: 9 });
            }
            case PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.sharedWithMe:
                return Response.json({ resources: [], nextCursor: null, changeCursor: 9 });
        }
        return undefined;
    } });
    recordAccountStoredContentServerRequirements({ serverUrl: home.homes.home!.serverUrl,
        requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
    await expect.poll(() => storage.getState().isDataReady).toBe(true);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the restored Account lifetime');
    await sync.refreshPluginAccountAvailability();
    const readAvailability = () => readPluginAccountAvailability(lifetime.scope);
    return { home, lifetime, readAvailability, claims: () => claims, writer: () => writer };
}

async function mountOpenIssues(fixture: Awaited<ReturnType<typeof serveStoredIssues>>) {
    const selected = await fixture.readAvailability().ensureCurrentAccountExecution(pluginId);
    if (selected.kind !== 'available') throw new Error(`Account execution unavailable: ${selected.code}`);
    const installed = await installPortableAccountPluginForTest({ manifest: currentManifest, activate,
        accountLifetime: fixture.lifetime, origin: { ...fixture.lifetime.scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody },
        packageName: '@happier-dev/plugins-telemetry', publishProjection: true });
    const screen = await renderScreen(<ServiceColumnResources projection={installed.projection} lifetime={fixture.lifetime}>
        <OpenIssues />
    </ServiceColumnResources>);
    return { screen, async dispose() { await screen.unmount(); await installed.dispose(); } };
}

describe('mounted Telemetry Collection adoption', () => {
    it('reaches the retained Open Issues value after one F18a claim', async () => {
        expect(historicalContract.contractDigest).toBe('fETeC_-n8YH_GSOiMl1ZTpYRjzIACBGkntdXRIPxRCQ');
        expect(currentContract.contractDigest).toBe('gxSo79CUg8bIE15iWmm4ytt0lFHYKhfWn1_yNhsvobM');
        const unpublish = publishBundle(currentManifest);
        const fixture = await serveStoredIssues({ currentWriter: historicalContract, heldContracts: [historicalContract] });
        try {
            const mounted = await mountOpenIssues(fixture);
            try {
                await vi.waitFor(() => expect(mounted.screen.getTextContent()).toContain('Open issues 1'));
                expect(fixture.claims()).toBe(1);
                expect(fixture.writer()).toBe(currentContract);
            } finally { await mounted.dispose(); }
        } finally { await fixture.home.dispose(); unpublish(); }
    });

    it.each(['compatible retained', 'newer incompatible'] as const)('does not re-claim an older bundle on reload (%s)', async (mode) => {
        const compatible = mode === 'compatible retained';
        const writer = compatible ? currentContract : normalize(PluginPortableReleaseManifestV1Schema.parse({ ...currentManifest,
            contributes: { ...currentManifest.contributes, accountCollections: [{ ...currentDeclaration, schemaVersion: 2, readableSchemaVersions: [2] }] } }));
        const unpublish = publishBundle(historicalManifest);
        try {
            for (let reload = 0; reload < 2; reload++) {
                const fixture = await serveStoredIssues({ currentWriter: writer, heldContracts: [historicalContract, writer] });
                try {
                    const { migrations: _migrations, ...definition } = historicalManifest.contributes.accountCollections![0]!;
                    const storage = createPluginUiAccountStorageScope({ pluginId, accountLifetime: fixture.lifetime, readAvailability: fixture.readAvailability });
                    const read = storage.collection(defineAccountCollection(definition)).sharing.sharedWithMe();
                    if (compatible) await expect(read).resolves.toMatchObject({ rows: [] });
                    else await expect(read).rejects.toMatchObject({ code: 'collection_update_required' });
                    expect(fixture.writer()).toBe(writer);
                    expect(fixture.claims()).toBe(0);
                } finally { await fixture.home.dispose(); }
            }
        } finally { unpublish(); }
    });
});
