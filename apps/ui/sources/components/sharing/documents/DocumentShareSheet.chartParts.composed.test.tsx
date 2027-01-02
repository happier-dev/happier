import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { router } from 'expo-router';
import { databaseConnectionReadSharePrincipals, DATABASE_PLUGIN_ID_V1, DatabaseConnectionShareReadOnlyLoginInputV1Schema } from '@happier-dev/database-protocol';
import { DATABASE_CONNECTION_COLLECTION_ID_V1, encodeAnalyticsViewArtifact, SAVED_DATABASE_QUERY_COLLECTION_ID_V1 } from '@happier-dev/database-protocol/v1';
import { SharedSavedSecretGrantsSetInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { SavedSecretResourceEnvelopeCensusResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readPresentationNotices } from '@/components/sessions/presentation/presentationNotices';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { ArtifactAccessGrantMutationResponseV1Schema, ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/compatibilityProjectionV1';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import {
    PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1, PluginCollectionSharingAddressV1Schema, PluginCollectionSharingErrorV1Schema,
    PluginCollectionSharingGetRequestV1Schema, PluginCollectionSharingGrantsResponseV1Schema, PluginCollectionSharingResourceV1Schema,
    PluginCollectionSharingSetGrantRequestV1Schema, PluginCollectionSharingSetGrantResponseV1Schema,
} from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import {
    normalizePluginAccountCollectionContractV1, PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
    PluginCollectionContractReadRequestV1Schema, PluginCollectionGetRequestV1Schema,
} from '@happier-dev/protocol/plugins/data/collectionsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ResolveSessionAccessPrincipalsRequestV1Schema, ResolveSessionAccessPrincipalsResponseV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { shareSheetTranslationsEnglish } from '@/text/translations/shareSheetTranslations.shared';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { DatabaseConnectionV1Schema } from '../../../../../../packages/plugins/database-workbench/src/connectionRecords';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/database-workbench/src/manifest';
import { savedDatabaseQueries } from '../../../../../../packages/plugins/database-workbench/src/savedQueries';

// The Home's HTTP, the computer's RPC and native presentation are the boundaries. The window, the Actions, the
// plugin's own Account runtime and the stores are real.
const daemonRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(daemonRpc));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, renderItemLimit: 40 });
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true, settleTransientConfirmations: false, spies: { confirm: vi.fn(async () => true) } }).module;
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await import('@/sync/ops/actions/defaultActionExecutor');
const { DocumentShareSheet } = await import('./DocumentShareSheet');
const { ModalProvider } = await import('@/modal');
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { answerSourceDeclaredAccountPluginForHome, prepareSourceDeclaredAccountPluginsForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { projectedActionToDefinition } = await import('@/components/appShell/currentUiContext/contributedActionDefinition');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { activate } = await import('../../../../../../packages/plugins/database-workbench/src/accountRuntime');

const ME = 'me';
const CHART = '55555555-5555-4555-8555-555555555555';
const MACHINE = 'my-computer';
const INSTALLATION = 'my-installation';
const HOME_URL = 'https://chart-parts.test';
const IDENTITY = 'srv_chart_parts';
const SHARE_READ_ONLY = 'connections/share-read-only';
const paths = PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1;

const DESIGN: PrincipalRefV1 = { kind: 'team', teamId: 'design' };
const SALES: PrincipalRefV1 = { kind: 'team', teamId: 'sales' };
const DESIGN_GROUP: PrincipalRefV1 = { kind: 'group', teamId: 'design', groupId: 'icons' };
const NAMES = { design: 'Design', sales: 'Sales', icons: 'Icon makers', ada: 'Ada Lovelace' } as const;
type NameKey = keyof typeof NAMES;
const nameOf = (id: string) => NAMES[id as NameKey] ?? id;
const keyOf = (ref: PrincipalRefV1) => ref.kind === 'account' ? `account:${ref.accountId}` : ref.kind === 'group' ? `group:${ref.teamId}:${ref.groupId}` : `team:${ref.teamId}`;
const portable = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
const contractOf = (id: string) => normalizePluginAccountCollectionContractV1({ pluginId: DATABASE_PLUGIN_ID_V1,
    contribution: portable.contributes.accountCollections.find(collection => collection.id === id)! });
const contracts = new Map([DATABASE_CONNECTION_COLLECTION_ID_V1, SAVED_DATABASE_QUERY_COLLECTION_ID_V1].map(id => [id, contractOf(id)]));

/** A Group's name as the Home sends it to somebody who may read it. */
const groupNameOf = (groupId: string) => ({ kind: 'available' as const, label: { content: { t: 'plain' as const, v: nameOf(groupId) }, recipientEnvelope: null } });
/** What every grant row of the Home says about whom it names: a Group's name travels beside an empty display name. */
const namedAs = (principal: PrincipalRefV1) => principal.kind === 'group' ? { display: { name: null }, groupName: groupNameOf(principal.groupId) }
    : { display: { name: nameOf(principal.kind === 'team' ? principal.teamId : principal.accountId) } };
const grantRow = (principal: PrincipalRefV1, accessLevel: 'view' | 'edit' = 'view') => ({ principal, accessLevel, createdByAccountId: ME, createdAt: 1,
    ...namedAs(principal) });

/** What the Home keeps: two rows, and for each the grants its owner gave. */
type Row = { ownerAccountId: string; revision: number; value: Record<string, unknown>; grants: { principal: PrincipalRefV1; accessLevel: 'view' | 'edit' }[]; readable: boolean };
let rows: { query: Row; database: Row };
/** Another query of the presser, which reads another database. Nobody showed them in the window. */
let elsewhere: { query: Row; database: Row };
/** What happens at the Home right after a query was shared. */
let afterQueryShare: (() => void) | null;
let refuse: { query?: boolean; database?: boolean | 'forbidden' };
let serverId: string;
/** How often a read-only login was made or given. */
let logins: number;
const LOGIN_ID = 'chart-shop-read-only';
const LOGIN_REF = formatSharedSavedSecretRefV1(LOGIN_ID);
const PAYROLL_LOGIN_ID = 'chart-payroll-read-only';
const PAYROLL_LOGIN_REF = formatSharedSavedSecretRefV1(PAYROLL_LOGIN_ID);
let publishedLogin: readonly PrincipalRefV1[];
let payrollLoginAudience: readonly PrincipalRefV1[];
let refuseLoginPublication: boolean;
let omittedSchemas: string[] | undefined;
let recipientEnvelopeStatus: 'prepared' | 'missing' | undefined;
let readinessReads: number;
let accountSecret: Uint8Array | undefined;
let dispose: Array<() => Promise<unknown> | unknown>;

function rowOf(collectionId: string, rowId: string): Row {
    const part = collectionId === DATABASE_CONNECTION_COLLECTION_ID_V1 ? 'database' as const : 'query' as const;
    return { shop: rows, 'query-3': rows, payroll: elsewhere, salaries: elsewhere }[rowId]![part];
}
function storedRow(collectionId: string, rowId: string) {
    const row = rowOf(collectionId, rowId);
    const stored = encodePluginCollectionLogicalValueV1({ contract: contracts.get(collectionId)!, isValidLogicalValue: () => true, encryptionMode: accountSecret ? 'e2ee' : 'plain',
        material: accountSecret ? { type: 'legacy', secret: accountSecret } : null,
        writePolicy: accountSecret ? admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) : null, randomBytes: length => new Uint8Array(length), value: row.value as never });
    if (stored.status === 'failed') throw new Error(stored.reason);
    return { rowId: stored.rowId, revision: row.revision, content: stored.content, projection: stored.projection };
}
const shared = (part: 'query' | 'database', from = rows) => from[part].grants.map(grant => `${keyOf(grant.principal)}:${grant.accessLevel}`);
const databasePresses = () => homes.requestsFor('/v1/actions/action.invoke').length;
const setGrants = () => homes.requestsFor(paths.setGrant).map(request => PluginCollectionSharingSetGrantRequestV1Schema.parse(request.input));

async function open(options: Readonly<{
    viewers?: readonly PrincipalRefV1[]; engine?: 'postgresql' | 'sqlite' | 'duckdb' | 'clickhouse' | 'bigquery'; queryOwner?: string; databaseOwner?: string;
    queryShared?: readonly PrincipalRefV1[]; databaseShared?: readonly PrincipalRefV1[]; sharedFor?: 'view' | 'edit'; chart?: 'query' | 'events' | 'document'; queryReadable?: boolean; unanswered?: boolean; groupHasGuests?: boolean; offerOwnCredential?: boolean | 'unavailable'; recipientEnvelopeStatus?: 'prepared' | 'missing';
}> = {}) {
    const { viewers = [DESIGN], engine = 'postgresql', queryOwner = ME, databaseOwner = queryOwner, queryShared = [], databaseShared = [], chart = 'query' } = options;
    refuse = {};
    logins = 0;
    publishedLogin = databaseShared;
    payrollLoginAudience = [];
    refuseLoginPublication = false;
    omittedSchemas = undefined;
    recipientEnvelopeStatus = options.recipientEnvelopeStatus;
    readinessReads = 0;
    const secret = accountSecret = recipientEnvelopeStatus ? new Uint8Array(32).fill(11) : undefined;
    const homeUrl = secret ? 'https://encrypted-chart-parts.example.test' : HOME_URL;
    const homeIdentity = secret ? `${IDENTITY}_encrypted` : IDENTITY;
    afterQueryShare = null;
    const view = (refs: readonly PrincipalRefV1[]) => refs.map(principal => ({ principal, accessLevel: options.sharedFor ?? 'view' }));
    const queryValue = (rowId: string, label: string, connectionRef: { ownerAccountId: string; connectionId: string }) => savedDatabaseQueries.schema.parse({ rowId, events: [],
        body: { ownerAccountId: queryOwner, rowId, queryId: rowId, revision: 3, label, connectionRef, parameters: [], visibility: 'shared', sql: 'select 1' } });
    const connectionValue = (connectionId: string, label: string) => DatabaseConnectionV1Schema.parse({ ownerAccountId: databaseOwner, connectionId, label, engine, savedSecretRef: 'secret-1',
        placement: 'machine', agentAccess: 'read', originScope: { kind: 'machine', serverId: homeIdentity, accountId: databaseOwner }, originMachine: { machineId: MACHINE, installationId: INSTALLATION } });
    rows = {
        query: { ownerAccountId: queryOwner, revision: 3, grants: view(queryShared), readable: queryOwner === ME || options.queryReadable === true,
            value: queryValue('query-3', 'Orders per week', { ownerAccountId: databaseOwner, connectionId: 'shop' }) },
        database: { ownerAccountId: databaseOwner, revision: 5, grants: view(databaseShared), readable: databaseOwner === ME,
            value: { ...connectionValue('shop', 'Shop'), ...(databaseShared.length ? { teamReadSecretRef: LOGIN_REF } : {}) } },
    };
    elsewhere = {
        query: { ownerAccountId: ME, revision: 3, grants: [], readable: true, value: queryValue('salaries', 'Salaries', { ownerAccountId: ME, connectionId: 'payroll' }) },
        database: { ownerAccountId: ME, revision: 5, grants: [], readable: true, value: connectionValue('payroll', 'Payroll') },
    };
    serverId = await homes.addHome({ name: 'Home', serverUrl: homeUrl, serverIdentityId: homeIdentity, accountId: ME, currentAccount: true, active: true,
        accountEncryptionMode: recipientEnvelopeStatus ? 'e2ee' : 'plain', teamsEnabled: true,
        ...(secret ? { credentials: { token: createAccountTokenForTests(ME, { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url') } } : {}) });
    if (secret) {
        const body = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: homeIdentity, accountId: ME });
        const currentness = { body: { ...body, accountScopedWriteV2At: null } };
        homes.answer(serverId, '/v1/account/encryption/currentness', currentness);
        homes.answer(serverId, '/v1/account/encryption/currentness?recipient=seal', currentness);
    }
    homes.answer(serverId, '/v1/features', { body: createRootLayoutFeaturesResponse() });
    await getServerFeaturesSnapshot({ serverId, force: true });
    answerWindowReads();
    homes.answer(serverId, 'POST /v1/teams/credential-resources/list', options.offerOwnCredential === 'unavailable'
        ? { status: 503, body: { error: 'feature_disabled' } }
        : { body: { resources: [], viewer: { offerOwnCredential: options.offerOwnCredential ?? true, manageCredentials: false }, nextCursor: null } });
    homes.answer(serverId, 'POST /v1/teams/groups/get', { body: {
        v: 1, id: 'icons', teamId: 'design', name: { kind: 'unavailable' }, description: null, archivedAt: null, memberCount: 2,
        management: { kind: 'native' }, capabilities: { updateMetadata: true, archive: true, restore: false, manageNativeMembers: true },
        ...(options.groupHasGuests === undefined ? {} : { hasGuests: options.groupHasGuests }),
    } });
    answerCollections();
    homes.answer(serverId, '/v1/account/saved-secrets/resources/materials', { select: (_input, { url }) => {
        const resourceId = new URL(url).searchParams.get('resourceId');
        expect([LOGIN_ID, PAYROLL_LOGIN_ID]).toContain(resourceId);
        const payroll = resourceId === PAYROLL_LOGIN_ID;
        const database = payroll ? elsewhere.database : rows.database;
        const ref = payroll ? PAYROLL_LOGIN_REF : LOGIN_REF;
        const audience = payroll ? payrollLoginAudience : publishedLogin;
        if (database.value.teamReadSecretRef !== ref) return { body: { resources: [] } };
        const mode = recipientEnvelopeStatus ? 'e2ee' : 'plain';
        return { body: { resources: [{
            resourceId, encryptionMode: mode,
            recipientEnvelope: mode === 'e2ee' ? { encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES)),
                recipientContentPublicKeyFingerprint: 'owner-key' } : null,
            storedContent: mode === 'e2ee' ? { t: 'encrypted', c: encodeBase64(new Uint8Array(48)) }
                : { t: 'plain', v: { v: 1, name: 'Shop read-only', kind: 'other', value: 'test login' } },
            entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Shop read-only', kind: 'other',
                ownerAccountId: ME, encryptionMode: mode, revision: database.revision, materialStatus: 'ready',
                audience: { accounts: [], teams: audience.flatMap(principal => principal.kind === 'team'
                    ? [{ ...principal, name: nameOf(principal.teamId) }] : []),
                groups: audience.flatMap(principal => principal.kind === 'group'
                    ? [{ ...principal, teamName: nameOf(principal.teamId), name: groupNameOf(principal.groupId) }] : []) },
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
            },
        }] } };
    } });
    homes.answer(serverId, '/v1/account/saved-secrets/resources/envelope-census', { select: (_input, { url }) => {
        readinessReads += 1;
        expect(new URL(url).searchParams.get('resourceId')).toBe(LOGIN_ID);
        const contentKey = new Uint8Array(32).fill(13);
        const account = (accountId: string) => ({ kind: 'account', accountId, name: accountId, firstName: accountId,
            lastName: null, username: null, avatarUrl: null });
        return { body: SavedSecretResourceEnvelopeCensusResponseV1Schema.parse({ resourceId: LOGIN_ID,
            revision: rows.database.revision, nextCursor: null, recipients: [
                { account: account('has-key'), readiness: { status: 'available', contentPublicKey: encodeBase64(contentKey),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentKey) }, envelopeStatus: recipientEnvelopeStatus },
                { account: account('no-key'), readiness: { status: 'unavailable', reason: 'plain_account' }, envelopeStatus: 'missing' },
            ] }) };
    } });
    homes.answer(serverId, 'POST /v1/account/saved-secrets/resources/grants', { select: input => {
        const grant = SharedSavedSecretGrantsSetInputV1Schema.parse(input);
        expect(grant.resourceId).toBe(LOGIN_ID);
        expect(grant.expectedRevision).toBe(rows.database.revision);
        expect(grant.accountGrants).toEqual([]);
        expect(grant.groupGrants).toEqual([]);
        publishedLogin = grant.teamGrants.map(teamId => ({ kind: 'team', teamId }));
        rows.database.revision += 1;
        return { body: { resourceId: LOGIN_ID, revision: rows.database.revision } };
    } });
    answerSourceDeclaredAccountPluginForHome(homes, serverId, DATABASE_PLUGIN_ID_V1);
    const install = await prepareSourceDeclaredAccountPluginsForTest([{ manifest: PLUGIN_MANIFEST, activate, packageName: '@happier-dev/plugins-database-workbench' }]);
    const credentials = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId });
    if (!credentials) throw new Error('The Home has no sign-in');
    await restoreConnectionToActiveServer(credentials);
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (accountLifetime?.scope.accountId !== ME) throw new Error('The Account was not restored');
    const installed = await install({ accountLifetime, publishProjection: true });
    dispose.push(() => installed.dispose());
    await answerComputer(homeIdentity);
    if (options.unanswered) homes.answer(serverId, `POST ${PLUGIN_COLLECTION_GET_HTTP_PATH_V1}`, { status: 503, body: { error: 'unavailable' } });

    const databaseChart = (rowId: string) => encodeAnalyticsViewArtifact({ title: 'Orders', source: { kind: 'database-query',
        savedQuery: { ownerAccountId: queryOwner, rowId, revision: 3 } }, presentation: { kind: 'table' } });
    const stored = chart === 'document' ? { header: { kind: 'launch-profile.v1', profileId: 'deploy', name: 'Deploy' },
        body: JSON.stringify({ kind: 'launch-profile.v1', profile: { v: 2, id: 'deploy', name: 'Deploy', createdAt: 1, updatedAt: 1 }, secretBindings: {} }) }
        : chart === 'events' ? encodeAnalyticsViewArtifact({ title: 'Orders', source: { kind: 'product-analytics', query: { operation: 'breakdown',
            input: { serverId: IDENTITY, environmentId: 'production', since: Date.parse('2026-12-01T00:00:00.000Z'), until: Date.parse('2026-12-02T00:00:00.000Z'), dimension: { kind: 'path' }, limit: 10 } } },
            presentation: { kind: 'chart', measure: 'events' } })
            : databaseChart('query-3');
    const artifacts = homes.artifacts(serverId);
    const artifactKey = secret ? new Uint8Array(32).fill(17) : undefined;
    const artifactCipher = artifactKey ? new ArtifactEncryption(artifactKey) : undefined;
    const dataEncryptionKey = secret && artifactKey ? encodeBase64(await (await Encryption.create(secret)).encryptEncryptionKey(artifactKey, { suite: 'legacy', purpose: 'artifact' }))
        : ARTIFACT_PLAIN_DATA_KEY_MARKER;
    const keep = async (content: typeof stored, version: number) => artifacts.replaceStoredRow({
        id: CHART, ownerAccountId: ME, access: 'owner', encryptionMode: artifactCipher ? 'e2ee' : 'plain', publicAudience: 'none',
        header: artifactCipher ? await sealArtifactHeader(artifactCipher, CHART, content.header, { ownerAccountId: ME }) : encodePlainArtifactStoredContent(content.header),
        headerVersion: version,
        body: artifactCipher ? await artifactCipher.encryptBody({ body: content.body }) : encodePlainArtifactStoredContent({ body: content.body }),
        bodyVersion: version, dataEncryptionKey, seq: version, createdAt: 1, updatedAt: version,
    });
    await keep(stored, 1);
    for (const principal of viewers) {
        const answer = await artifacts.handle(`/v1/artifacts/${CHART}/access/grants`, { method: 'PUT', body: JSON.stringify({ artifactId: CHART, principal, accessLevel: 'view' }) });
        if (!answer?.ok) throw new Error(`The chart could not be shared: ${await answer?.text()}`);
    }
    const onRequestClose = vi.fn();
    const sheet = (key: string) => <><ModalProvider>{null}</ModalProvider><DocumentShareSheet key={key} artifactId={CHART}
        kind={chart === 'document' ? 'launch-profile.v1' : ANALYTICS_VIEW_ARTIFACT_KIND_V1} name="Orders" onRequestClose={onRequestClose} /></>;
    const screen = await renderScreen(sheet('first-open'));
    for (const principal of viewers) await waitForHomeGovernance(() => expect(screen.findByTestId(`document-share-grant-${keyOf(principal)}`)).not.toBeNull());
    const id = 'document-share-chart-parts';
    const has = (suffix = '') => screen.findByTestId(`${id}${suffix}`) !== null;
    return {
        screen, onRequestClose, has, reopen: () => screen.update(sheet('fresh-open')),
        line: () => screen.findByTestId(id) ? text(screen.findByTestId(id)) : null,
        waitForLine: (expected: string) => waitForHomeGovernance(() => expect(screen.findByTestId(id) ? text(screen.findByTestId(id)) : null).toContain(expected)),
        waitForNoLine: () => waitForHomeGovernance(() => expect(has()).toBe(false)),
        button: () => has('-share') ? text(screen.findByTestId(`${id}-share`)) : null,
        /** Somebody who may edit the chart points it at another query of its owner. */
        pointChartAt: (rowId: string) => keep(databaseChart(rowId), 2),
        press: () => screen.pressByTestIdAsync(`${id}-share`),
        answerReview: async (decision: 'approve' | 'reject' = 'approve', presenter: 'machine' | 'app' = 'machine') => {
            const control = presenter === 'app'
                ? decision === 'approve' ? 'app-shell-confirmation-confirm' : 'app-shell-confirmation-decline'
                : `actions.confirmation-review.decision-${decision}`;
            await waitForHomeGovernance(() => expect(screen.findByTestId(control)).not.toBeNull());
            await screen.pressByTestIdAsync(control);
        },
        takeBack: async (principal: PrincipalRefV1) => {
            await screen.pressByTestIdAsync(`document-share-grant-${keyOf(principal)}`);
            await screen.pressByTestIdAsync(`document-share-remove:${keyOf(principal)}`);
            await screen.pressByTestIdAsync(`document-share-remove-confirm:${keyOf(principal)}`);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`document-share-grant-${keyOf(principal)}`)).toBeNull());
        },
        stays: (part: 'query' | 'database') => has(`-stays:${part}`) ? text(screen.findByTestId(`${id}-stays:${part}`)) : null,
        id,
    };
}

function text(node: unknown): string {
    const visit = (value: unknown): string => typeof value === 'string' ? value : Array.isArray(value) ? value.map(visit).filter(Boolean).join(' ')
        : value && typeof value === 'object' && 'children' in value ? visit((value as { children: unknown }).children) : '';
    return visit(node);
}

function answerWindowReads() {
    homes.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
    homes.answer(serverId, '/v1/teams/groups/list', { body: { items: [], nextCursor: null } });
    homes.answer(serverId, '/v1/user/search', { body: { users: [], nextCursor: null } });
    homes.answer(serverId, '/v1/artifact-folders', { body: { folders: [] } });
    // The stand-in store keeps the chart's grants without names; the Home sends each with the name of whom it reaches.
    homes.answer(serverId, `/v1/artifacts/${CHART}/access/grants`, { select: async (_input, { url, init }) => {
        const { pathname, search } = new URL(url, HOME_URL);
        const answer = await homes.artifacts(serverId).handle(`${pathname}${search}`, init);
        if (!answer) throw new Error('The store has no answer for the chart\u2019s grants');
        if (!answer.ok) return { status: answer.status, body: await answer.json() };
        const schema = (init?.method ?? 'GET').toUpperCase() === 'GET' ? ArtifactAccessGrantsListResponseV1Schema : ArtifactAccessGrantMutationResponseV1Schema;
        const body = schema.parse(await answer.json());
        return { body: schema.parse({ ...body, grants: body.grants.map(grant => ({ ...grant, ...namedAs(grant.principal) })) }) };
    } });
    homes.answer(serverId, `/v1/artifacts/${CHART}/folder`, { body: { folder: null } });
    homes.answer(serverId, '/v1/public-shares', { body: { publicShares: [] } });
    homes.answer(serverId, '/v1/artifact-signed-in-links', { body: { publicShares: [] } });
    homes.answer(serverId, 'POST /v1/session-access/principals/resolve', { select: input => ({ body: ResolveSessionAccessPrincipalsResponseV1Schema.parse({ v: 1,
        principals: ResolveSessionAccessPrincipalsRequestV1Schema.parse(input).subjects.map(subject => subject.kind === 'account'
            ? { kind: 'account', accountId: subject.accountId, firstName: nameOf(subject.accountId), lastName: null, username: null, avatarUrl: null }
            : subject.kind === 'team' ? { ...subject, name: nameOf(subject.teamId) }
                : { ...subject, name: groupNameOf(subject.groupId), teamName: nameOf(subject.teamId) }) }) }) });
}

function answerCollections() {
    const refusal = (error: string, status: number) => ({ status, body: PluginCollectionSharingErrorV1Schema.parse({ error }) });
    homes.answer(serverId, `POST ${PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1}`, { select: input => ({ body: { access: 'writable',
        contract: contracts.get(PluginCollectionContractReadRequestV1Schema.parse(input).ref.collectionId) } }) });
    homes.answer(serverId, `POST ${PLUGIN_COLLECTION_GET_HTTP_PATH_V1}`, { select: input => {
        const { collectionId, rowId } = PluginCollectionGetRequestV1Schema.parse(input);
        // The Account's own rows only: somebody else's row isn't here.
        return { body: { row: rowOf(collectionId, rowId).ownerAccountId === ME ? storedRow(collectionId, rowId) : null, absenceEpoch: 0 } };
    } });
    homes.answer(serverId, `POST ${paths.grants}`, { select: input => {
        const address = PluginCollectionSharingAddressV1Schema.parse(input);
        const row = rowOf(address.collectionId, address.rowId);
        if (row.ownerAccountId !== ME) return refusal('collection_unavailable', 404);
        return { body: PluginCollectionSharingGrantsResponseV1Schema.parse({ ...address, access: 'owner',
            grants: row.grants.map(grant => grantRow(grant.principal, grant.accessLevel)) }) };
    } });
    homes.answer(serverId, `POST ${paths.get}`, { select: input => {
        const { readerContext: _reader, ...address } = PluginCollectionSharingGetRequestV1Schema.parse(input);
        // What the Home says of a row nobody shared with this Account.
        if (!rowOf(address.collectionId, address.rowId).readable) return refusal('collection_unavailable', 404);
        return { body: PluginCollectionSharingResourceV1Schema.parse({ ...address, access: 'view', encryptionMode: 'plain', encryptedDataKey: null,
            row: storedRow(address.collectionId, address.rowId) }) };
    } });
    homes.answer(serverId, `POST ${paths.setGrant}`, { select: input => {
        const request = PluginCollectionSharingSetGrantRequestV1Schema.parse(input);
        const row = rowOf(request.collectionId, request.rowId);
        if (row.ownerAccountId !== ME) return refusal('collection_unavailable', 404);
        if (refuse.query) return refusal('collection_subject_ineligible', 409);
        if (request.expectedRevision !== row.revision) return refusal('collection_revision_conflict', 409);
        if (request.preserveHigherAccess && request.accessLevel === 'view'
            && row.grants.some(grant => keyOf(grant.principal) === keyOf(request.principal) && grant.accessLevel === 'edit')) {
            return { body: PluginCollectionSharingSetGrantResponseV1Schema.parse({ changed: false }) };
        }
        // One grant for each principal, as the Home keeps them.
        row.grants = [...row.grants.filter(grant => keyOf(grant.principal) !== keyOf(request.principal)), { principal: request.principal, accessLevel: request.accessLevel }];
        afterQueryShare?.();
        return { body: PluginCollectionSharingSetGrantResponseV1Schema.parse({ changed: true }) };
    } });
}

/** What the database and the plugin's handler do with a confirmed press. */
function makeReadOnlyLogin({ target, audience }: ReturnType<typeof DatabaseConnectionShareReadOnlyLoginInputV1Schema.parse>): ActionExecuteResult {
    expect(target.ownerAccountId).toBe(ME);
    const database = rowOf(DATABASE_CONNECTION_COLLECTION_ID_V1, target.connectionId);
    if (refuse.database === 'forbidden') return {
        ok: false, errorCode: 'forbidden', error: 'Shared resource creation did not settle', effectAttempted: true,
        failureCause: { phase: 'database.share_login_save', errorClass: 'Error', errorCode: 'forbidden', httpStatus: null },
    };
    if (refuse.database) return { ok: false, errorCode: 'database_read_role_forbidden', error: 'The database refused the login.', effectAttempted: false };
    const had = database.grants.map(grant => keyOf(grant.principal));
    const requested = databaseConnectionReadSharePrincipals(audience);
    expect(had.filter(key => !requested.some(principal => keyOf(principal) === key))).toEqual([]);
    const existing = database.value.teamReadSecretRef;
    if (!existing) logins += 1;
    database.revision += 1;
    for (const principal of requested) if (!had.includes(keyOf(principal))) database.grants.push({ principal, accessLevel: 'view' });
    if (refuseLoginPublication) {
        return { ok: false, errorCode: 'saved_secret_recipient_preparation_pending', error: 'Login publication unfinished',
            effectAttempted: true, details: { shareStage: 'grants' } };
    }
    const payroll = database === elsewhere.database;
    database.value = { ...database.value, teamReadSecretRef: payroll ? PAYROLL_LOGIN_REF : LOGIN_REF };
    if (recipientEnvelopeStatus) recipientEnvelopeStatus = 'prepared';
    if (payroll) payrollLoginAudience = requested;
    else publishedLogin = requested;
    return { ok: true, result: { ok: true, ...(omittedSchemas ? { omittedSchemas } : {}) } };
}

/** My computer, which makes the read-only login: it answers the plugin's declared Action like the real one. */
async function answerComputer(homeIdentity: string) {
    const declared = portable.contributes.actions.find(action => action.id === SHARE_READ_ONLY);
    if (!declared) throw new Error('The Workbench no longer declares its read-only share');
    const { id, title, scopes, surfaces, execution, dangerLevel, confirmation } = declared;
    const action = { ...PluginProjectedActionV2Schema.parse({ id, pluginId: DATABASE_PLUGIN_ID_V1, title, scopes, surfaces, execution, dangerLevel,
        ...(confirmation ? { confirmation } : {}), occurrenceId: 'workbench:current', available: true }),
    executionOrigin: { serverIdentityId: homeIdentity, materializationRef: { machineId: MACHINE, pluginId: DATABASE_PLUGIN_ID_V1, materializationId: 'current' } } };
    const definition = projectedActionToDefinition(action, null);
    // The computer's executor is the real one. It has no window of its own, so an unconfirmed press comes back with
    // its review, and only the confirmed press reaches the database.
    const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
        listContributedActionDefinitions: () => [definition],
        invokeContributedAction: async ({ input, context }) => {
            if (!context.presentUserApproval) return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' };
            return makeReadOnlyLogin(DatabaseConnectionShareReadOnlyLoginInputV1Schema.parse(input));
        },
    }));
    const { machine, machineProjection } = await answerExternalActionAccountForHome(homes, serverId, { actionId: 'action.invoke', tokenEpoch: 0, machineId: MACHINE, installationId: INSTALLATION,
        requesterInvocation: 'optional', failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
        execute: async (input, { target, requestId, ...transport }) => {
            const result = await receiver.execute('action.invoke', input, {
                surface: 'ui', authority: resolveInvocationAuthority({ credential: 'account', surface: 'ui', actionId: 'action.invoke' }),
                ...(transport.invocation ? { actionCaller: transport.invocation.caller, presentUserConfirmation: transport.invocation.presentUserConfirmation } : { actionCaller: { kind: 'host' } }),
                actionsSettings: normalizeActionsSettingsV1({ v: 1 }), interactivePresentation: 'unavailable',
                serverId, serverIdentityId: homeIdentity, runtimeAccountId: ME, externalActionTarget: target,
                ...(requestId ? { actionRequestId: requestId } : {}),
                ...(transport.authorization ? { externalActionExecutionAuthorization: transport.authorization } : {}),
            });
            return result.ok ? result.result : result;
        } });
    await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: ME }, [
        { ...machineProjection, active: true, activeAt: Date.now(),
            storageMode: machine.access.resourceMode, dataEncryptionKey: machine.dataEncryptionKey, access: machine.access },
    ]); });
    daemonRpc.mockImplementation(async (request: { method: string }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: { [`${DATABASE_PLUGIN_ID_V1}/${SHARE_READ_ONLY}`]: action } } };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
        throw new Error(`Unanswered computer request: ${request.method}`);
    });
}

beforeEach(async () => {
    standardCleanup();
    await homes.reset();
    daemonRpc.mockReset();
    vi.mocked(router.push).mockClear();
    dispose = [];
    await initializeRealAppRuntimeForTests();
    installHomeGovernanceBoundaries(homes);
});
afterEach(async () => { for (const undo of dispose) await act(async () => { await undo(); }); standardCleanup(); await homes.reset(); });

/** The window's English words, as its own table writes them. */
const table = shareSheetTranslationsEnglish.en.documents.chartParts;
/** The chart's own query and database are named unless a case says otherwise. */
function words(key: keyof typeof table, params: Readonly<{ name?: string; names?: string; query?: string; database?: string }> = {}): string {
    const entry = table[key];
    return typeof entry === 'string' ? entry : entry({ name: '', names: '', query: ' “Orders per week”', database: ' “Shop”', ...params });
}

describe('what a shared database chart still needs', () => {
    it('says the chart needs its query and database, and shares both with the same Team on one press', async () => {
        const window = await open();
        await window.waitForLine('To open it, they also need its query “Orders per week” and read access to the database “Shop”.');
        expect(window.button()).toBe(words('shareBoth'));
        expect([shared('query'), shared('database'), setGrants(), logins]).toEqual([[], [], [], 0]);
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect(shared('query')).toEqual(['team:design:view']);
        expect(shared('database')).toEqual(['team:design:view']);
        // The pinned revision is what was shared, and it is a reading share.
        expect(setGrants()).toEqual([expect.objectContaining({ collectionId: SAVED_DATABASE_QUERY_COLLECTION_ID_V1, rowId: 'query-3', principal: DESIGN, accessLevel: 'view' })]);
        expect(logins).toBe(1);
        expect([window.stays('query'), window.stays('database')]).toEqual([null, null]);
    });

    it('offers a Guest the query and explains why the database cannot be shared', async () => {
        const window = await open({ offerOwnCredential: false });
        await window.waitForLine('To open it, they also need its query “Orders per week” and read access to the database “Shop”.');
        await window.waitForLine('This Team does not let you offer one of your own credentials.');
        expect(window.button()).toBe(words('shareQuery'));
        await window.press();
        await window.waitForLine(words('needsDatabase'));
        expect(window.button()).toBeNull();
        expect(shared('query')).toEqual(['team:design:view']);
        expect(databasePresses()).toBe(0);
        expect(logins).toBe(0);
    });

    it.each([false, true])('keeps the database offer when the credential read is unavailable and save is refused=%s', async saveRefused => {
        const window = await open({ offerOwnCredential: 'unavailable' });
        await window.waitForLine(words('needsBoth'));
        expect(window.button()).toBe(words('shareBoth'));
        if (saveRefused) refuse.database = 'forbidden';
        await window.press();
        await window.answerReview();
        if (saveRefused) await window.waitForLine('This Team does not let you offer one of your own credentials.');
        else await window.waitForNoLine();
        expect(databasePresses()).toBe(2); // Review, then the confirmed Action.
        expect(shared('database')).toEqual(saveRefused ? [] : ['team:design:view']);
    });

    it('offers the query and database to a Group even when its guest status is unknown', async () => {
        const window = await open({ viewers: [DESIGN_GROUP] });
        await window.waitForLine(words('needsBoth'));
        expect(window.line()).toContain(words('groupGuestsUnknown', { name: 'Icon makers' }));
        expect(window.button()).toBe(words('shareBoth'));
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect(shared('query')).toEqual(['group:design:icons:view']);
        expect([shared('database'), logins]).toEqual([['group:design:icons:view'], 1]);
    });

    it('uses the Group grant when a Team grant leaves its guest out', async () => {
        const window = await open({ viewers: [DESIGN_GROUP], queryShared: [DESIGN], databaseShared: [DESIGN], groupHasGuests: true });
        await window.waitForLine(words('groupGuests', { name: 'Icon makers' }));
        expect(window.line()).toContain(words('needsBoth'));
        expect(window.button()).toBe(words('shareBoth'));
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect(shared('query')).toEqual(['team:design:view', 'group:design:icons:view']);
        expect(shared('database')).toEqual(['team:design:view', 'group:design:icons:view']);
    });

    it('recognizes that a Team grant already covers the Group without guests', async () => {
        const window = await open({ viewers: [DESIGN_GROUP], queryShared: [DESIGN], databaseShared: [DESIGN], groupHasGuests: false });
        await window.waitForNoLine();
        expect(window.button()).toBeNull();
        expect(databasePresses()).toBe(0);
    });

    it('names only the database when the query is already shared with them', async () => {
        const window = await open({ queryShared: [DESIGN] });
        await window.waitForLine(words('needsDatabase'));
        expect(window.line()).not.toContain(words('needsBoth'));
        expect(window.button()).toBe(words('shareDatabase'));
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect([shared('query'), setGrants(), shared('database')]).toEqual([['team:design:view'], [], ['team:design:view']]);
    });

    it('says a database file can’t be shared, and offers only the query', async () => {
        const window = await open({ engine: 'sqlite' });
        await window.waitForLine(words('file'));
        expect(window.line()).toContain(words('fileAndQuery'));
        expect(window.button()).toBe(words('shareQuery'));
        await window.press();
        await waitForHomeGovernance(() => expect(window.button()).toBeNull());
        // The file stays the reason they can't open it: nothing promises more.
        expect(window.line()).toBe(words('file'));
        expect([shared('query'), shared('database'), logins]).toEqual([['team:design:view'], [], 0]);
    });

    it('names the person whose query it is, and offers nothing the presser can’t share', async () => {
        const window = await open({ queryOwner: 'ada' });
        await window.waitForLine(words('needsQuery', { query: '' }));
        expect(window.line()).toContain(words('queryBelongsTo', { name: 'Ada Lovelace' }));
        expect(window.button()).toBeNull();
    });

    it('shares its own database beside somebody else’s query', async () => {
        const window = await open({ queryOwner: 'ada', databaseOwner: ME, queryReadable: true });
        await window.waitForLine(words('queryBelongsTo', { name: 'Ada Lovelace' }));
        // Only the presser's own part is named; the other one has its owner.
        expect(window.line()).toContain(words('needsBoth', { query: '' }));
        expect(window.button()).toBe(words('shareDatabase'));
        await window.press();
        await window.answerReview();
        await window.waitForLine(words('needsQuery', { query: '' }));
        expect([shared('database'), setGrants(), window.button()]).toEqual([['team:design:view'], [], null]);
    });

    it.each([false, true])('finishes a refused login publication after reopening (existing login %s)', async existing => {
        const window = await open({ viewers: [DESIGN, SALES], queryShared: [DESIGN, SALES],
            databaseShared: existing ? [DESIGN] : [] });
        refuseLoginPublication = true;
        await window.waitForLine(words('needsDatabase'));
        await window.press();
        await window.answerReview();
        await window.waitForLine(words('databaseFailed'));
        expect(shared('database')).toEqual(['team:design:view', 'team:sales:view']);
        expect(publishedLogin).toEqual(existing ? [DESIGN] : []);
        expect(rows.database.value.teamReadSecretRef).toBe(existing ? LOGIN_REF : undefined);
        const created = logins;
        refuseLoginPublication = false;
        await window.reopen();
        await window.waitForLine(words('needsDatabase'));
        expect(window.button()).toBe(words('shareDatabase'));
        await window.press();
        await window.answerReview('approve', existing ? 'app' : 'machine');
        await waitForHomeGovernance(() => expect({ line: window.line(), publishedLogin,
            grantRequests: homes.requestsFor('/v1/account/saved-secrets/resources/grants').length,
        }).toEqual({ line: null, publishedLogin: [DESIGN, SALES], grantRequests: existing ? 1 : 0 }));
        expect([setGrants(), logins - created, publishedLogin]).toEqual([[], existing ? 0 : 1, [DESIGN, SALES]]);
        expect(homes.requestsFor('/v1/account/saved-secrets/resources/grants')).toHaveLength(existing ? 1 : 0);
    });

    it('shows the Workbench warning when successful setup omitted schemas', async () => {
        const window = await open({ queryShared: [DESIGN] });
        omittedSchemas = ['private', 'internal'];
        await window.waitForLine(words('needsDatabase'));
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect(readPresentationNotices()).toContainEqual(expect.objectContaining({ severity: 'warning',
            message: 'Setup skipped these schemas for the new read-only login (private, internal).' }));
    });

    it.each(['duckdb', 'clickhouse', 'bigquery'] as const)('shares the query without read-only login setup for %s', async engine => {
        const window = await open({ engine });
        await window.waitForLine(words('needsBoth'));
        expect(window.button()).toBe(words('shareQuery'));
        await window.press();
        await window.waitForLine(words('needsDatabase'));
        expect([window.button(), shared('query'), databasePresses()]).toEqual([null, ['team:design:view'], 0]);
    });

    it('offers to prepare the available recipient and clears the offer beside a Team member without a usable key', async () => {
        const window = await open({ queryShared: [DESIGN], databaseShared: [DESIGN], recipientEnvelopeStatus: 'missing' });
        await window.waitForLine(words('needsDatabase'));
        expect(window.button()).toBe(words('shareDatabase'));
        await window.press();
        await window.answerReview();
        await waitForHomeGovernance(() => expect(recipientEnvelopeStatus).toBe('prepared'));
        await window.waitForNoLine();
        expect(readinessReads).toBeGreaterThan(1);
        expect([logins, setGrants()]).toEqual([0, []]);
    });

    it('offers nothing when the connection and login are already shared', async () => {
        const window = await open({ queryShared: [DESIGN], databaseShared: [DESIGN] });
        await waitForHomeGovernance(() => expect(homes.requestsFor(`/v1/account/saved-secrets/resources/materials?resourceId=${LOGIN_ID}`)).toHaveLength(1));
        await window.waitForNoLine();
        expect(window.button()).toBeNull();
    });

    it('grants nothing again to a Team that has everything', async () => {
        const window = await open({ viewers: [DESIGN, SALES], queryShared: [DESIGN], databaseShared: [DESIGN] });
        await window.waitForLine(words('needsBoth'));
        expect(window.line()).toContain(words('missingFor', { names: 'Sales' }));
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect(setGrants().map(request => request.principal)).toEqual([SALES]);
        expect([shared('query'), shared('database')]).toEqual([['team:design:view', 'team:sales:view'], ['team:design:view', 'team:sales:view']]);
    });

    it('shares nothing when somebody pointed the chart at another query meanwhile, and names the new ones', async () => {
        const window = await open();
        await window.waitForLine(words('needsBoth'));
        await window.pointChartAt('salaries');
        await window.press();
        await waitForHomeGovernance(() => expect(window.line()).not.toContain('Orders per week'));
        expect(window.line()).toBe(words('needsBoth', { query: ' “Salaries”', database: ' “Payroll”' }));
        expect([shared('query'), shared('database'), shared('query', elsewhere), shared('database', elsewhere)]).toEqual([[], [], [], []]);
        expect([setGrants(), databasePresses(), logins]).toEqual([[], 0, 0]);
        // The press after the new names were read is a press for them.
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect([shared('query', elsewhere), shared('database', elsewhere)]).toEqual([['team:design:view'], ['team:design:view']]);
        expect([shared('query'), shared('database')]).toEqual([[], []]);
    });

    it('shares no database when the query reads another one by the time it is shared', async () => {
        const window = await open();
        await window.waitForLine(words('needsBoth'));
        afterQueryShare = () => { rows.query.value = { ...rows.query.value, body: { ...(rows.query.value.body as object), connectionRef: { ownerAccountId: ME, connectionId: 'payroll' } } }; };
        await window.press();
        await window.waitForLine(words('needsDatabase', { database: ' “Payroll”' }));
        expect([shared('query'), shared('database'), shared('database', elsewhere)]).toEqual([['team:design:view'], [], []]);
        expect([databasePresses(), logins]).toEqual([0, 0]);
    });

    it('leaves a share that gives more than reading as it is', async () => {
        const window = await open({ viewers: [DESIGN, SALES], queryShared: [DESIGN], databaseShared: [DESIGN], sharedFor: 'edit' });
        await window.waitForLine(words('missingFor', { names: 'Sales' }));
        await window.press();
        await window.answerReview();
        await window.waitForNoLine();
        expect([shared('query'), shared('database')]).toEqual([['team:design:edit', 'team:sales:view'], ['team:design:edit', 'team:sales:view']]);
        expect(setGrants().map(request => request.principal)).toEqual([SALES]);
    });

    it.each(['query', 'database'] as const)('keeps the other share when the %s fails, says why, and the next press does only the rest', async failing => {
        const other = failing === 'query' ? 'database' : 'query';
        const window = await open();
        await window.waitForLine(words('needsBoth'));
        refuse[failing] = true;
        await window.press();
        await window.answerReview();
        await window.waitForLine(words(failing === 'query' ? 'needsQuery' : 'needsDatabase'));
        await window.waitForLine(words(failing === 'query' ? 'queryFailed' : 'databaseFailed'));
        // The reason is the refusal's own sentence, not its code.
        expect(window.line()).not.toMatch(/collection_|database_read_role_forbidden|_ineligible/);
        expect(window.line()!.replace(words(failing === 'query' ? 'needsQuery' : 'needsDatabase'), '').replace(words(failing === 'query' ? 'queryFailed' : 'databaseFailed'), '').trim()).not.toBe('');
        expect([shared(failing), shared(other)]).toEqual([[], ['team:design:view']]);
        refuse = {};
        const before = { grants: setGrants().length, login: databasePresses() };
        await window.press();
        if (failing === 'database') await window.answerReview();
        await window.waitForNoLine();
        expect(shared(failing)).toEqual(['team:design:view']);
        expect(other === 'query' ? setGrants().length - before.grants : databasePresses() - before.login).toBe(0);
    });

    it('leaves everything as it is when the database’s own confirmation is closed', async () => {
        const window = await open({ queryShared: [DESIGN] });
        await window.waitForLine(words('needsDatabase'));
        await window.press();
        await window.answerReview('reject');
        await waitForHomeGovernance(() => expect(window.button()).toBe(words('shareDatabase')));
        expect([window.line(), shared('database'), logins]).toEqual([words('needsDatabase'), [], 0]);
    });

    it('says what stays shared when the chart is taken back, and opens the page that takes it back', async () => {
        const window = await open({ queryShared: [DESIGN], databaseShared: [DESIGN] });
        await waitForHomeGovernance(() => expect(homes.requestsFor(paths.grants).length).toBeGreaterThanOrEqual(2));
        expect(window.has()).toBe(false);
        await window.takeBack(DESIGN);
        await waitForHomeGovernance(() => expect(window.stays('query')).toBe(words('queryStays', { names: 'Design' })));
        expect(window.stays('database')).toBe(words('databaseStays', { names: 'Design' }));
        expect([shared('query'), shared('database')]).toEqual([['team:design:view'], ['team:design:view']]);
        for (const part of ['query', 'database'] as const) {
            vi.mocked(router.push).mockClear();
            await window.screen.pressByTestIdAsync(`${window.id}-open:${part}`);
            await waitForHomeGovernance(() => expect(router.push).toHaveBeenCalledTimes(1));
            const target = decodeURIComponent(String(vi.mocked(router.push).mock.calls[0]![0]));
            expect(target).toContain(DATABASE_PLUGIN_ID_V1);
            // The address carries the connection as the Workbench's own encoded target.
            const connection = /\/target\/([^/?]+)/.exec(target)?.[1] ?? '';
            expect(JSON.parse(Buffer.from(connection, 'base64url').toString('utf8'))).toEqual({ kind: 'connection', ownerAccountId: ME, connectionId: 'shop' });
            expect(target.includes('query-3')).toBe(part === 'query');
        }
        expect(window.onRequestClose).toHaveBeenCalled();
    });

    it('says nothing about staying when neither part was shared', async () => {
        const window = await open();
        await window.waitForLine(words('needsBoth'));
        await window.takeBack(DESIGN);
        await window.waitForNoLine();
        expect([window.stays('query'), window.stays('database')]).toEqual([null, null]);
    });

    it.each([
        ['a Product Analytics chart', { chart: 'events' }], ['a chart nobody else sees', { viewers: [] }], ['a document that isn’t a chart', { chart: 'document' }],
    ] as const)('says nothing for %s', async (_what, options) => {
        const window = await open(options);
        await waitForHomeGovernance(() => expect(window.screen.findByTestId('document-share-search') ?? window.screen.getTextContent()).toBeTruthy());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
        expect(window.has()).toBe(false);
        expect(homes.requestsFor(paths.grants)).toEqual([]);
    });

    it('offers to check again when the parts can’t be read', async () => {
        const window = await open({ unanswered: true });
        await waitForHomeGovernance(() => expect(window.has('-failed')).toBe(true));
        answerCollections();
        await window.screen.pressByTestIdAsync(`${window.id}-retry`);
        await window.waitForLine(words('needsBoth'));
    });
});
