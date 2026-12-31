import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DATABASE_CONNECTION_COLLECTION_ID_V1, SAVED_DATABASE_QUERY_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, DATABASE_ROWS_READ_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, databaseActionLocalIdV1,
    type DatabaseActionIdV1 } from '@happier-dev/database-protocol';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/compatibilityProjectionV1';
import {
    normalizePluginAccountCollectionContractV1, PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
} from '@happier-dev/protocol/plugins/data/collectionsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/database-workbench/src/manifest';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { describeApprovalRequestFields, readDatabaseChangeApprovalTarget } = await import('./approvalFieldValues');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');

beforeEach(async () => { standardCleanup(); await harness.reset(); });
afterEach(() => { standardCleanup(); });

const connectionId = 'c0nnection-row-id';
const readContract = (id: string) => normalizePluginAccountCollectionContractV1({ pluginId: DATABASE_PLUGIN_ID_V1,
    contribution: PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST).contributes.accountCollections.find(collection => collection.id === id)! });
const connections = readContract(DATABASE_CONNECTION_COLLECTION_ID_V1);
const queries = readContract(SAVED_DATABASE_QUERY_COLLECTION_ID_V1);

async function review(row: object | null, folded?: DatabaseActionIdV1, share: typeof connections | null = null) {
    const contract = share ?? connections;
    const { pluginId, collectionId, schemaVersion, contractDigest } = contract;
    const serverId = await harness.addHome({ name: 'Home', serverUrl: 'https://database-connection.test', accountId: 'person', accountEncryptionMode: 'plain' });
    harness.answer(serverId, '/v1/features', { body: createRootLayoutFeaturesResponse() });
    await getServerFeaturesSnapshot({ serverId, force: true });
    const availability = PluginAvailabilityActionHttpPathsV1;
    harness.answer(serverId, `POST ${availability['account.plugins.availability.materializations.read']}`, { body:
        { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] } });
    harness.answer(serverId, `POST ${availability['account.plugins.availability.intents.list']}`, { body: {
        availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [], intentReads: [{ pluginId, response: {
            availabilityCursor: 1, hostingCapability: { enabled: false }, release: null, uiArtifacts: [], packageAssets: [],
            intent: { pluginId, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled',
                writableCollections: [{ pluginId, collectionId, schemaVersion, contractDigest }], revision: 'claim' },
        } }],
    } });
    harness.answer(serverId, `POST ${PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1}`, { body: { access: 'writable', contract } });
    harness.answer(serverId, `POST ${PLUGIN_COLLECTION_GET_HTTP_PATH_V1}`, { body: { row, absenceEpoch: 0 } });
    if (folded) {
        const request = { kind: 'plugin_target_action' as const, qualifiedActionId: folded, secretInputPaths: [], status: 'open' as const,
            input: { target: { kind: 'connection', ownerAccountId: 'person', connectionId } } };
        return renderScreen(<ActionApprovalFieldsCard collapsed serverId={serverId} presentation={describeApprovalRequestFields(request)}
            databaseTarget={readDatabaseChangeApprovalTarget(request as unknown as TargetActionApprovalRequestV1)} />);
    }
    if (share) return renderScreen(<ApprovalReviewFacts actionId="plugins.collections.shared.grants.set" actionArgs={{
        collectionRef: { pluginId, collectionId, schemaVersion, contractDigest }, rowId: connectionId,
        principal: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view', expectedRevision: 1,
    }} preview={null} status="open" serverId={serverId} testID="connection-share" />);
    return renderScreen(<ApprovalReviewFacts actionId="action.invoke" actionArgs={{
        action: { pluginId, localId: databaseActionLocalIdV1(DATABASE_ACCESS_SET_ACTION_ID_V1) },
        input: { agentAccess: 'readWriteAsk', target: { kind: 'connection', ownerAccountId: 'person', connectionId } },
    }} preview={null} status="open" serverId={serverId} testID="connection-review" />);
}

function store(contract: typeof connections, value: Parameters<typeof encodePluginCollectionLogicalValueV1>[0]['value']) {
    const stored = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: () => true, encryptionMode: 'plain',
        material: null, writePolicy: null, randomBytes: length => new Uint8Array(length),
        value });
    if (stored.status === 'failed') throw new Error(stored.reason);
    const { rowId, content, projection } = stored;
    return { rowId, revision: 1, content, projection };
}

const storedConnection = (): object => store(connections, { ownerAccountId: 'person', connectionId, label: 'Shop reporting', engine: 'postgresql',
    savedSecretRef: 'secret-1', placement: 'machine', agentAccess: 'read' });
const storedQuery = (): object => store(queries, { rowId: connectionId, events: [], body: { ownerAccountId: 'person', rowId: connectionId, queryId: connectionId, revision: 1,
    label: 'Orders per week', connectionRef: { ownerAccountId: 'person', connectionId: 'other' }, parameters: [], visibility: 'shared', sql: 'select 1' } });

it('names a saved connection by the name its owner gave it', async () => {
    const screen = await review(storedConnection());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shop reporting'));
});

it.each([
    ['a saved connection by name', connections, storedConnection, 'Shop reporting', 'Database connections'],
    ['a saved query by name', queries, storedQuery, 'Orders per week', 'Saved database queries'],
    ['a saved query it can’t read as such', queries, (): null => null, 'Its name can’t be shown.', 'Saved database queries'],
] as const)(
    'a request to share a plugin’s item says %s, what kind it is and which plugin it is from, never an id', async (_words, contract, row, expected, kind) => {
        const { pluginId, contractDigest } = contract;
        const screen = await review(row(), undefined, contract);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(`Item ${expected}`));
        const text = screen.getTextContent();
        expect(text).toContain('Plugin Database');
        expect(text).toContain(`Kind ${kind}`);
        for (const raw of [connectionId, pluginId, contractDigest, 'Collection ref', 'Row id', 'Contract digest']) expect(text).not.toContain(raw);
    });

it('says so when the connection can’t be read, and keeps its id within reach', async () => {
    const screen = await review(null);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Its name can’t be shown.'));
});

it.each([DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_ROWS_READ_ACTION_ID_V1])('says in the folded question of %s that its database can’t be named, instead of a dash', async actionId => {
    const screen = await review(null, actionId);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Its name can’t be shown.'));
    expect(screen.getTextContent()).not.toContain('—');
});
