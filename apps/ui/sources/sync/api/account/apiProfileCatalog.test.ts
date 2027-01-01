import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import {
    ArtifactHttpReadV1Schema,
    ArtifactReadBatchHttpInputV1Schema,
    ArtifactReadBatchResponseV1Schema,
    ArtifactReadHeadersBatchResponseV1Schema,
} from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@/encryption/base64';
import { isLegacyAuthCredentials, TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getStorage } from '@/sync/domains/state/storage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { getActiveServerAccountScope, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { pushRuntimeFetchOverlay, resetRuntimeFetch, setRuntimeFetch, type RuntimeFetch } from '@/utils/system/runtimeFetch';
import { readProfileCatalog, readProfileCatalogInContext, readProfileCatalogProjection, readProfileCatalogProjectionInContext, withProfileAccount, prepareProfileRecordMutationsInContext, writeProfileRecord } from './apiProfileCatalog';
import { buildLaunchProfileArtifactHeaderV1, LaunchProfileArtifactV1Schema } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readStoredRoleBodyV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import * as savedSecretCatalogApi from './apiSavedSecretCatalog';
import { readMcpServerCatalog } from './apiMcpServerCatalog';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferMutationV1Schema, type ProfileTransferRowReadResponseV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import type { ProfileRowV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { ProfileRecordV1Schema, openProfileRecordContentV1, ProfileRowMutationV1Schema, type ProfileRowMutationV1, PROFILE_RECORDS_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, PROFILE_REFERENCE_GUARD_ROUTE_V1, buildProfilePhysicalKey } from '@happier-dev/protocol/profiles/profileRecordV1';
import { observeProfileCatalog, resetProfileCatalogEngineForTests } from '@/sync/engine/settings/profileCatalogEngine';
import { getProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } from '@/sync/store/settings/profileCatalogSnapshot';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { planSyncActionsFromChanges, plannedArtifactKinds, plannedChangesAffectProfileCatalog } from '@/sync/runtime/orchestration/changesPlanner';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { deleteSavedSecretResource } from '@/sync/ops/settings/savedSecretResourceOperations';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { getSavedSecretCatalogSnapshot, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { AccountSettingsUpgradeInputV1Schema } from '@happier-dev/protocol/account/settings/accountSettingsUpgradeV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { AccountSettingsPersistedObjectSchema } from '@happier-dev/protocol/account/settings/accountSettingsPersistedObject';
import { deriveSettingsSecretsKeySetV1, encryptSecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowMutationV1Schema, sealMcpServerCatalogContentV1, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { ManagedListOutputV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachinePresetListResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { createOwnerRecipientCensusBoundary } from '@/dev/testkit/harness/ownerRecipientCensusBoundary';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { DEFAULT_NOTIFICATIONS_SETTINGS_V1 } from '@happier-dev/protocol/account/settings/legacyNotifications';
import { act, createDeferred, renderHook } from '@/dev/testkit';
import { useAiLaunchProfilesWithReadState } from '@/sync/store/useAiLaunchProfiles';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { refreshProfileCatalog, invalidateProfileCatalogProjection } from '@/sync/engine/settings/profileCatalogEngine';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { readUiProfileCatalogSnapshot } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { readAccountSettingsUpgradeFailure } from '@/sync/engine/settings/accountSettingsUpgradeOpening';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
beforeAll(loadSyncSingletonForTests);
const http = vi.fn<RuntimeFetch>();
let scope: { serverId: string; accountId: string };
let secretResources: unknown[];
let sourceRaw: Readonly<Record<string, unknown>>;
let guardRevision: number;
let profileRequests: string[];
let artifactRequests: string[];
let transferControl: ProfileTransferRowReadResponseV1;
let profileArtifact: Artifact | null;
let convertedRoles: Map<string, Artifact> | undefined;
let currentnessGets = 0;
const settingsReadCounter = { count: 0 };
let settingsHeadVersion: number | undefined;
function readSecretMetadataFixture(): Response {
    const resources = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: secretResources }).resources;
    return Response.json({ resources: resources.map(resource => resource.entry) });
}
const promotionActionsSettings = normalizeActionsSettingsV1({ v: 1, actions: {},
    approvalWaivedSurfaces: { 'secrets.shared.promote': ['ui'] } });
function emptyArtifactListFixture(url: string): Response {
    const query = new URL(url).searchParams;
    // The server preserves the legacy array only for unfiltered reads.
    // Exact-kind Profile discovery requires its completeness envelope.
    if (!['kind', 'kinds', 'unclassified'].some(key => query.has(key))) return Response.json([]);
    return Response.json({ items: [], hasUnclassified: false,
        ...(query.has('kinds') || query.has('unclassified')
            ? { coverage: { status: 'complete', unclassifiedCount: 0 } } : {}) });
}
function readAbsentReferenceCatalogFixture(path: string, init?: RequestInit): Response | undefined {
    // These Accounts store no rows in the other reference domains. Explicit wire
    // absence lets the real census readers distinguish that fact from unsupported HTTP.
    // Machine templates and managed Machines can name a Saved Secret too; their reads are POST Actions.
    if (path === machinePresetActionEndpointPathV1('machines.presets.list')) {
        return Response.json(ManagedMachinePresetListResultV1Schema.parse({ kind: 'listed', presets: [] }));
    }
    if (path === managedMachineActionEndpointPathV1('machines.managed.list')) {
        return Response.json(ManagedListOutputV1Schema.parse({ machines: [] }));
    }
    if ((init?.method ?? 'GET') !== 'GET') return;
    if ([REMOTE_HOST_ROWS_ROUTE_V1, NOTIFICATION_CHANNELS_ROUTE_V1, MCP_SERVER_CATALOG_ROWS_ROUTE_V1, ACP_CATALOG_ROWS_ROUTE_V1,
        PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/configurations`,
        `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/registry-sources`].includes(path)) {
        return Response.json({ status: 'absent' });
    }
}
function credentialsFor(name: string): AuthCredentials {
    return { token: `e30.${Buffer.from(JSON.stringify({ sub: `account-${name}` })).toString('base64url')}.signature` };
}
/** Restore resolves once the transport is prepared; the socket dials, then publishes the observation. */
async function connectedAccountObservation(credentials: AuthCredentials) {
    await expect.poll(() => apiSocket.getAccountEncryptionObservationBinding(credentials)).not.toBeNull();
    return apiSocket.getAccountEncryptionObservationBinding(credentials)!;
}
async function activateHome(name: string) {
    await disconnectActiveServerConnection();
    const profile = await upsertAndActivateServer({ serverUrl: `https://profile-home-${name}.example.test`, name });
    const next = { serverId: profile.id, accountId: `account-${name}` };
    const credentials = credentialsFor(name);
    await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id }, credentials);
    await restoreConnectionToActiveServer(credentials);
    getStorage().setState({ profileScope: next, settingsScope: next });
    return next;
}
/** A Home is known by its identity before a Saved Secret is sealed or imported for it. */
async function reconnectIdentifiedHomeA(credentials: AuthCredentials = credentialsFor('a')) {
    await disconnectActiveServerConnection();
    await setServerProfileIdentityForUrl('https://profile-home-a.example.test', 'srv_profile_home_a');
    await TokenStorage.setCredentialsForServerUrl('https://profile-home-a.example.test', { serverId: scope.serverId }, credentials);
    await restoreConnectionToActiveServer(credentials);
    getStorage().setState({ profileScope: scope, settingsScope: scope });
}
const page = { status: 'listed', rows: [{ id: 'p', revision: 2, content: { t: 'plain', v: ProfileRecordV1Schema.parse({
    v: 1, id: 'p', definition: { kind: 'artifact', artifactId: 'a' }, enabled: true, promptStack: [], secretBindings: {},
}) } }], nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 3, transferControl: { status: 'absent' } };
beforeEach(async () => {
    retireActiveServerAccountScopeLifetime();
    http.mockReset();
    secretResources = [];
    sourceRaw = {};
    guardRevision = 3;
    profileRequests = [];
    artifactRequests = [];
    transferControl = { status: 'absent' };
    profileArtifact = null;
    convertedRoles = undefined;
    currentnessGets = 0;
    settingsHeadVersion = undefined;
    http.mockResolvedValue(Response.json(page));
    setRuntimeFetch(async (url, init) => {
        const requestUrl = new URL(String(url));
        const path = requestUrl.pathname;
        if ([PROFILE_ROWS_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_TRANSFER_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1]
            .some(route => route === path)) profileRequests.push(path);
        if (path === '/v1/artifacts' || path.startsWith('/v1/artifacts/')) artifactRequests.push(path);
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
        if (path === '/v1/account/profile') return Response.json({ id: 'account-a' });
        if (path === '/v1/account/encryption/currentness') {
            currentnessGets++;
            return Response.json(createPlainAccountEncryptionCurrentnessFixture(settingsHeadVersion === undefined ? {} : { settingsVersion: settingsHeadVersion }));
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v2/account/settings') { if ((init?.method ?? 'GET') === 'GET') settingsReadCounter.count++; return Response.json({ version: 4, content: { t: 'plain', v: sourceRaw } }); }
        if (path === '/v1/artifacts' && init?.method === 'POST' && convertedRoles) {
            const request = JSON.parse(String(init.body));
            const role = ArtifactHttpReadV1Schema.parse({ id: request.id, header: request.header, body: request.body,
                dataEncryptionKey: request.dataEncryptionKey, ownerAccountId: scope.accountId, access: 'owner', encryptionMode: 'plain',
                publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            expect(convertedRoles.has(role.id)).toBe(false);
            convertedRoles.set(role.id, role);
            return Response.json({ ...role, created: true });
        }
        if (path === '/v1/artifacts') return emptyArtifactListFixture(String(url));
        if (path.startsWith('/v1/artifacts/') && (init?.method ?? 'GET') === 'GET') {
            const role = convertedRoles?.get(decodeURIComponent(path.slice('/v1/artifacts/'.length)));
            if (role) return Response.json(role);
        }
        if (path === '/v1/artifacts/a' && profileArtifact) return Response.json(profileArtifact);
        if (path === '/v1/artifacts/read' && init?.method === 'POST') {
            const request = ArtifactReadBatchHttpInputV1Schema.parse(JSON.parse(String(init.body)));
            const readArtifact = (id: string) => profileArtifact?.id === id ? profileArtifact : convertedRoles?.get(id);
            const missing = (artifactId: string) => ({
                artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false,
            } as const);
            if ('projection' in request) {
                return Response.json(ArtifactReadHeadersBatchResponseV1Schema.parse({
                    projection: 'headers',
                    items: request.artifactIds.map(artifactId => {
                        const artifact = readArtifact(artifactId);
                        if (!artifact) return missing(artifactId);
                        const { body: _body, ...header } = artifact;
                        return { artifactId, ok: true, artifact: header };
                    }),
                }));
            }
            return Response.json(ArtifactReadBatchResponseV1Schema.parse({
                items: request.artifactIds.map(artifactId => {
                    const artifact = readArtifact(artifactId);
                    return artifact ? { artifactId, ok: true, artifact, recipientCensus: null } : missing(artifactId);
                }),
            }));
        }
        if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: guardRevision });
        if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(transferControl);
        if (path === '/v1/machines/presets/list' && init?.method === 'POST') return Response.json({ kind: 'listed', presets: [] });
        if (path === '/v1/machines/managed/actions/list' && init?.method === 'POST') return Response.json({ machines: [] });
        if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete'] && init?.method === 'POST') {
            return Response.json({ error: 'resource_in_use' }, { status: 400 });
        }
        if (path === '/v1/account/saved-secrets/resources') return readSecretMetadataFixture();
        if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: secretResources });
        const referenceCatalog = readAbsentReferenceCatalogFixture(path, init);
        if (referenceCatalog) return referenceCatalog;
        // A configured HTTP payload may be reused across requests; each actual
        // response still has its own body, including canonical rereads.
        if (path === PROFILE_ROWS_ROUTE_V1 || path === PROFILE_RECORDS_ROUTE_V1 || path === PROFILE_RECORD_READ_ROUTE_V1) return (await http(url, init)).clone();
        return Response.json({ error: 'not_found' }, { status: 404 });
    });
    scope = await activateHome('a');
});
afterEach(async () => {
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    resetProfileCatalogEngineForTests();
    resetProfileCatalogSnapshotsForTests();
    await disconnectActiveServerConnection();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
});
describe('Profile catalog captured Account transport', () => {
    it.each(['active', 'native'] as const)('reads an addressed %s Profile through selection without opening the whole catalog', async kind => {
        const { readSelectedProfileCatalogProfileInContext } = await import('./apiProfileCatalog');
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Selected Profile', createdAt: 1, updatedAt: 1 });
        const saved = ProfileRecordV1Schema.parse({ ...page.rows[0].content.v, definition: { kind: 'inline', profile } });
        const content = { t: 'plain', v: saved };
        if (kind === 'active') {
            transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: {
                v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [],
            } } };
        }
        http.mockImplementation(async (url, init) => {
            if (new URL(String(url)).pathname === PROFILE_RECORD_READ_ROUTE_V1) {
                expect(init?.method).toBe('POST');
                expect(JSON.parse(String(init?.body))).toEqual({ id: profile.id, includeTransferControl: true });
                return Response.json({ row: { status: 'present', revision: 2, content }, transferControl: { ...transferControl, checkedAt: 12 } });
            }
            return Response.json({ ...page, transferControl, rows: [{ id: saved.id, revision: 2, content }] });
        });
        expect(await withProfileAccount(scope, undefined, context => readSelectedProfileCatalogProfileInContext(context, profile.id)))
            .toMatchObject({ id: profile.id, name: profile.name, profileRecordRevision: 2 });
        expect(profileRequests).toEqual([PROFILE_RECORD_READ_ROUTE_V1]);
    });

    it.each([false, true])('cancels a shared catalog read only after its last reader leaves (%s)', async cancelBoth => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const firstCaller = new AbortController();
        const secondCaller = new AbortController();
        const firstAccount = await captureLazyActionAccountContext(scope.serverId, firstCaller.signal);
        const secondAccount = await captureLazyActionAccountContext(scope.serverId, secondCaller.signal);
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        let bodySignal: AbortSignal | undefined;
        http.mockImplementation(async (_url, init) => {
            bodySignal = init?.signal ?? undefined;
            const body = createDeferred<void>(bodySignal);
            void release.promise.then(() => body.resolve());
            if (!cancelBoth) {
                started.resolve();
                await body.promise;
                return Response.json(page);
            }
            return new Response(new ReadableStream<Uint8Array>({
                async pull(controller) {
                    started.resolve();
                    await body.promise;
                    controller.enqueue(new TextEncoder().encode(JSON.stringify(page)));
                    controller.close();
                },
            }), { headers: { 'Content-Type': 'application/json' } });
        });
        const first = readProfileCatalogInContext(firstAccount, firstCaller.signal);
        const second = readProfileCatalogInContext(secondAccount, secondCaller.signal);
        try {
            expect(await Promise.race([started.promise.then(() => 'reading'), first, second])).toBe('reading');
            await act(async () => {});
            firstCaller.abort();
            expect(await first).toMatchObject({ status: 'unavailable', reason: 'cancelled' });
            if (cancelBoth) {
                secondCaller.abort();
                expect(await second).toMatchObject({ status: 'unavailable', reason: 'cancelled' });
                expect(bodySignal?.aborted).toBe(true);
            } else {
                expect(bodySignal?.aborted).toBe(false);
                release.resolve();
                expect(await second).toMatchObject({ status: 'ready' });
            }
            expect(profileRequests.filter(path => path === PROFILE_ROWS_ROUTE_V1)).toHaveLength(1);
        } finally {
            release.resolve();
            await Promise.allSettled([first, second]);
            firstAccount.dispose();
            secondAccount.dispose();
        }
    });

    it('saves an active Profile once and publishes its acknowledgement without refetching the inventory', async () => {
        const { createUiProfileActionExecuteV1 } = await import('@/sync/ops/actions/profileActionDeps');
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Maintained Profile', createdAt: 1, updatedAt: 1 });
        let saved = ProfileRecordV1Schema.parse({ ...page.rows[0].content.v, definition: { kind: 'inline', profile } });
        let revision = 2;
        transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: {
            v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [],
        } } };
        http.mockImplementation(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === PROFILE_RECORD_READ_ROUTE_V1) {
                expect(JSON.parse(String(init?.body))).toEqual({ id: profile.id, includeTransferControl: true });
                return Response.json({ row: { status: 'present', revision, content: { t: 'plain', v: saved } }, transferControl });
            }
            if (path === PROFILE_RECORDS_ROUTE_V1) {
                const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init?.body)));
                expect(mutation).toMatchObject({ id: profile.id, operation: 'update', expectedRevision: revision });
                if (mutation.content?.t !== 'plain') throw new Error('Expected the Profile writer to seal plaintext');
                saved = mutation.content.v;
                revision++;
                guardRevision++;
                return Response.json({ status: 'updated', revision, cursor: guardRevision, referenceGuardRevision: guardRevision });
            }
            return Response.json({ ...page, referenceGuardRevision: guardRevision, transferControl,
                rows: [{ id: saved.id, revision, content: { t: 'plain', v: saved } }] });
        });
        const release = observeProfileCatalog(scope);
        try {
            await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)?.catalog.status).toBe('ready'));
            profileRequests.length = 0;
            artifactRequests.length = 0;
            const result = await withProfileAccount(scope, undefined, context => createUiProfileActionExecuteV1(context)({
                actionId: 'launch_profiles.save', input: { id: profile.id, profile: { ...profile, updatedAt: 2 }, expectedRevision: 2,
                    secretBindings: { TEST_API_KEY: null } },
            }, {}));
            expect(result).toMatchObject({ ok: true, result: { status: 'updated', id: profile.id, revision: 3 } });
            await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)?.catalog).toMatchObject({
                status: 'ready', referenceGuardRevision: 4, records: [{ revision: 3, record: { secretBindings: { TEST_API_KEY: null } } }],
            }));
            expect(profileRequests).toEqual([PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1]);
            expect(artifactRequests).toEqual([]);

            const rowId = buildProfilePhysicalKey(profile.id);
            publishHomeAccountChange(scope.serverId, [rowId, PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY], {
                feedPageConsumed: true, profileCatalogAffects: true, changeKinds: ['account'],
                entityRevisions: { [rowId]: revision, [PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY]: guardRevision },
            });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(profileRequests).toEqual([PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1]);
            expect(artifactRequests).toEqual([]);

            profileRequests.length = 0;
            const again = await withProfileAccount(scope, undefined, context => createUiProfileActionExecuteV1(context)({
                actionId: 'launch_profiles.save', input: { id: profile.id, profile: { ...profile, updatedAt: 3 }, expectedRevision: 3,
                    secretBindings: { TEST_OTHER_KEY: null } },
            }, {}));
            expect(again).toMatchObject({ ok: true, result: { status: 'updated', id: profile.id, revision: 4 } });
            expect(getProfileCatalogSnapshot(scope)?.catalog).toMatchObject({ status: 'ready', referenceGuardRevision: 5,
                records: [{ revision: 4, record: { secretBindings: { TEST_OTHER_KEY: null } } }],
            });
            expect(profileRequests).toEqual([PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1]);
            expect(artifactRequests).toEqual([]);
        } finally { release(); }
    });

    it('saves a native Profile from its own row without opening the inventory first', async () => {
        const { createUiProfileActionExecuteV1 } = await import('@/sync/ops/actions/profileActionDeps');
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Native Profile', createdAt: 1, updatedAt: 1 });
        const saved = ProfileRecordV1Schema.parse({ ...page.rows[0].content.v, definition: { kind: 'inline', profile } });
        const writes: unknown[] = [];
        http.mockImplementation(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === PROFILE_RECORD_READ_ROUTE_V1) {
                return Response.json({ row: { status: 'present', revision: 2, content: { t: 'plain', v: saved } }, transferControl });
            }
            if (path === PROFILE_RECORDS_ROUTE_V1) {
                writes.push(JSON.parse(String(init?.body)));
                return Response.json({ status: 'updated', revision: 3, cursor: 4, referenceGuardRevision: 4 });
            }
            return Response.json({ ...page, transferControl, rows: [{ id: saved.id, revision: 2, content: { t: 'plain', v: saved } }] });
        });
        const result = await withProfileAccount(scope, undefined, context => createUiProfileActionExecuteV1(context)({
            actionId: 'launch_profiles.save', input: { id: profile.id, profile: { ...profile, updatedAt: 2 }, expectedRevision: 2 },
        }, {}));
        expect(result).toMatchObject({ ok: true, result: { status: 'updated', id: profile.id, revision: 3 } });
        expect(writes).toEqual([expect.objectContaining({ id: profile.id, operation: 'update', expectedRevision: 2 })]);
        expect(profileRequests.slice(0, 2)).toEqual([PROFILE_RECORD_READ_ROUTE_V1, PROFILE_RECORDS_ROUTE_V1]);
    });

    it('admits 300 Profile storage rows once at final projection disclosure', async () => {
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        scope = await activateHome('warm-count');
        const binding = await connectedAccountObservation(credentialsFor('warm-count'));
        await binding.read();
        const rows = Array.from({ length: 300 }, (_, index) => ({ ...page.rows[0], id: `profile-${index}`,
            content: { t: 'plain', v: ProfileRecordV1Schema.parse({ ...page.rows[0]!.content.v, id: `profile-${index}` }) } }));
        http.mockResolvedValue(Response.json({ ...page, rows }));
        try {
            const before = currentnessGets;
            const projection = await readProfileCatalogProjection(scope, undefined, { migrateSkills: false });
            expect(projection.catalog).toMatchObject({ status: 'ready' });
            if (projection.catalog.status !== 'ready') throw new Error('Expected all captured Profile rows');
            expect(projection.catalog.records).toHaveLength(300);
            expect(currentnessGets - before).toBeLessThanOrEqual(1);
        } finally { installDisconnectedServerSocketBoundary(); }
    });
    it('settles a Profile options read for a mismatched Account instead of leaving it loading', async () => {
        const unavailableScope = { ...scope, accountId: 'another-account' };
        getStorage().setState(state => ({ settingsScope: unavailableScope, settings: { ...state.settings, wrapChatCodeBlocks: true } }));
        const hook = await renderHook(() => ({
            catalog: useAiLaunchProfilesWithReadState(),
            facts: useSessionAuthoringControlFacts({ machineId: null, serverId: unavailableScope.serverId }),
        }));
        try {
            await vi.waitFor(() => expect(getProfileCatalogSnapshot(unavailableScope)?.catalog)
                .toMatchObject({ status: 'unavailable', reason: 'scope-retired' }));
            expect(hook.getCurrent().catalog).toMatchObject({ profiles: [], loading: false, unavailableReason: 'scope-retired' });
            expect(hook.getCurrent().facts).toMatchObject({ profilesLoading: false, profilesUnavailableReason: 'scope-retired' });
            expect(getProfileCatalogSnapshot(scope)).toBeNull();
        } finally {
            await hook.unmount();
        }
    });

    it('shows the first checked Profile read while a wake requires a newer census, without granting runtime authority', async () => {
        const first = createDeferred<Response>();
        const second = createDeferred<Response>();
        let reads = 0;
        const profile = AIBackendProfileSchema.parse({ id: 'p', name: 'Checked Profile', createdAt: 1, updatedAt: 2 });
        const response = (revision: number) => Response.json({ ...page, rows: [{ id: 'p', revision,
            content: { t: 'plain', v: { ...page.rows[0].content.v, definition: { kind: 'legacy', profile } } } }] });
        http.mockImplementation(async () => ++reads === 1 ? first.promise : second.promise);
        const release = observeProfileCatalog(scope);
        try {
            await vi.waitFor(() => expect(reads).toBe(1));
            const refresh = invalidateProfileCatalogProjection(scope);
            first.resolve(response(2));
            await vi.waitFor(() => expect(reads).toBe(2));
            expect(getProfileCatalogSnapshot(scope)).toMatchObject({ stale: true, dataComplete: true,
                catalog: { status: 'loading' }, data: [{ revision: 2, record: { definition: { profile: { name: 'Checked Profile' } } } }] });
            expect(readUiProfileCatalogSnapshot(getProfileCatalogSnapshot(scope)!)).toMatchObject({ available: false,
                profiles: [{ name: 'Checked Profile' }] });
            second.resolve(response(3));
            await refresh;
            expect(getProfileCatalogSnapshot(scope)).toMatchObject({ stale: false, catalog: { status: 'ready' },
                data: [{ revision: 3 }] });
        } finally {
            first.resolve(response(2));
            second.resolve(response(3));
            release();
        }
    });
    it('moves Profile Skill selections and exclusion identities through the captured projection without rewriting raw censuses', async () => {
        const roles = new Map<string, Artifact>();
        convertedRoles = roles;
        let record = ProfileRecordV1Schema.parse({ v: 1, id: 'profile', enabled: true, secretBindings: {}, skillSeeds: ['existing'],
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'profile', name: 'Profile', createdAt: 1, updatedAt: 1 } },
            promptStack: [{ id: 'legacy-skill', enabled: true, placement: 'skill_instructions', ref: { kind: 'bundle', artifactId: 'a' } }] });
        const retainedStack = record.promptStack;
        profileArtifact = { id: 'a', ownerAccountId: scope.accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_bundle.v2', title: 'Skill', bundleSchemaId: 'skills.skill_md_v1' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, entries: [{ path: 'SKILL.md', contentKind: 'utf8',
                contentBase64: Buffer.from('---\nname: skill\ndescription: Profile skill\n---\nProfile skill').toString('base64') }], createdAtMs: 1, updatedAtMs: 1 }) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        let revision = 2;
        const mutations: ProfileRowMutationV1[] = [];
        http.mockImplementation(async (_url, init) => {
            if (init?.method === 'POST') {
                const mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                expect(mutation).toMatchObject({ operation: 'update', expectedRevision: revision, artifactRevision: null });
                const opened = openProfileRecordContentV1({ mode: 'plain', material: null, expectedId: record.id, content: mutation.content });
                if (opened.status !== 'opened') throw new Error('Expected a valid captured Profile producer');
                record = opened.record;
                mutations.push(mutation);
                return Response.json({ status: 'updated', revision: ++revision, cursor: 1, referenceGuardRevision: ++guardRevision });
            }
            return Response.json({ ...page, referenceGuardRevision: guardRevision,
                rows: [{ id: record.id, revision, content: { t: 'plain', v: record } }] });
        });
        expect(await readProfileCatalog(scope)).toMatchObject({ status: 'ready', records: [{ record: { skillSeeds: ['existing'] } }] });
        expect(mutations).toHaveLength(0);
        const definitionOnly = await withProfileAccount(scope, undefined, context => readProfileCatalogProjectionInContext(context, undefined, {
            deferCleanup: true, migrateSkills: false,
        }));
        expect(definitionOnly.catalog).toMatchObject({ status: 'ready', records: [{ revision: 2,
            record: { skillSeeds: ['existing'], promptStack: retainedStack } }] });
        expect(mutations).toHaveLength(0);
        const first = await withProfileAccount(scope, undefined, context => readProfileCatalogProjectionInContext(context, undefined, { deferCleanup: true }));
        expect(first.catalog).toMatchObject({ status: 'ready', referenceGuardRevision: 4,
            records: [{ revision: 3, record: { skillSeeds: [], promptStack: [], definition: { kind: 'inline', profile: {
                startsAs: { kind: 'role', roleId: [...roles.keys()][0] },
                capabilitySelection: { skills: { forceIncludeSkillIds: ['existing', 'a'] } },
            } } } }] });
        expect(roles.size).toBe(1);
        const storedBody = [...roles.values()][0]?.body;
        const opened = storedBody && ArtifactBodyEnvelopeV1StoredSchema.parse(decodePlainArtifactStoredContent(storedBody));
        expect(opened && readStoredRoleBodyV1(opened.body)?.instructions)
            .toMatchObject([{ id: 'legacy-skill', skillMigrationV1: true }]);
        const second = await withProfileAccount(scope, undefined, context => readProfileCatalogProjectionInContext(context, undefined, { deferCleanup: true }));
        expect(second.catalog).toMatchObject({ status: 'ready', referenceGuardRevision: 4 });
        expect(mutations).toHaveLength(1);
        if (record.definition.kind !== 'inline') throw new Error('Expected the converted inline Preset');
        record = ProfileRecordV1Schema.parse({ ...record, definition: { kind: 'inline', profile: { ...record.definition.profile,
            capabilitySelection: { skills: { forceIncludeSkillIds: ['existing'] } },
        } } });
        revision++;
        guardRevision++;
        for (let pass = 0; pass < 2; pass++) {
            const reloaded = await withProfileAccount(scope, undefined,
                context => readProfileCatalogProjectionInContext(context, undefined, { deferCleanup: true }));
            expect(reloaded.catalog).toMatchObject({ status: 'ready', records: [{ record: { definition: { profile: {
                capabilitySelection: { skills: { forceIncludeSkillIds: ['existing'] } },
            } } } }] });
            expect(mutations).toHaveLength(1);
        }
    });
    it('keeps current shared material available while older material stays unreadable', async () => {
        sourceRaw = { secrets: [{ id: 'future-material', name: 'Future', kind: 'token', createdAt: 1, updatedAt: 1,
            encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'future-secret-envelope', c: 'opaque' } } }] };
        const source = sourceRaw;
        http.mockImplementation(async () => Response.json({ ...page, rows: [] }));
        secretResources = [{ resourceId: 'already-ready', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Current', kind: 'token', value: 'current-private' } },
            entry: { ref: 'happier:shared-secret:v1:already-ready', source: 'shared_resource', relationship: 'owner',
                name: 'Current', kind: 'token', revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }];
        await reconnectIdentifiedHomeA();
        await refreshSavedSecretCatalog(scope);
        expect(getSavedSecretCatalogSnapshot(scope)).toMatchObject({ status: 'ready',
            materializedSecrets: [{ id: 'happier:shared-secret:v1:already-ready', encryptedValue: { value: 'current-private' } }] });
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(scope)?.unreadableOlderSecrets)
            .toMatchObject([{ secretId: 'future-material' }]));
        expect(sourceRaw).toBe(source);
    });
    it('seals a composite Profile update with the admitted Account write policy', async () => {
        const profile = AIBackendProfileSchema.parse({ id: 'p', name: 'Existing Profile', createdAt: 1, updatedAt: 2 });
        const saved = { ...page.rows[0].content.v, definition: { kind: 'legacy' as const, profile } };
        http.mockImplementation(async () => Response.json({
            ...page, rows: [{ id: 'p', revision: 2, content: { t: 'plain', v: saved } }],
        }));
        const record = { ...saved, enabled: false };
        const prepare = withProfileAccount(scope, undefined, async context => {
            const catalog = await readProfileCatalogInContext(context, undefined, { readSourceBaseline: true });
            if (catalog.status !== 'ready') throw new Error(`fixture_catalog_${catalog.status}`);
            return prepareProfileRecordMutationsInContext(context, {
                catalog,
                artifactsById: new Map(),
                records: [{ record, revision: 2 }],
                expectedMode: 'plain',
            });
        });

        await expect(prepare).resolves.toMatchObject([{
            operation: 'update',
            expectedRevision: 2,
            content: { t: 'plain', v: record },
        }]);
    });
    it('selects composite import only from captured legacy source and keeps fresh native inactive control on update', async () => {
        const otherPersonal = '00000000-0000-4000-8000-000000000001';
        const profile = AIBackendProfileSchema.parse({ id: 'p', name: 'Staged', createdAt: 1, updatedAt: 2 });
        const record = { ...page.rows[0].content.v, definition: { kind: 'legacy' as const, profile },
            secretBindings: { OTHER: otherPersonal } };
        sourceRaw = { profiles: [profile], secretBindingsByProfileId: { p: { OTHER: otherPersonal } } };
        http.mockResolvedValue(Response.json({ ...page, rows: [{ id: 'p', revision: 2, content: { t: 'plain', v: record } }] }));
        const prepare = () => withProfileAccount(scope, undefined, async context => {
            const catalog = await readProfileCatalogInContext(context, undefined, { readSourceBaseline: true });
            if (catalog.status !== 'ready') throw new Error(`fixture_catalog_${catalog.status}`);
            const source = catalog.source;
            const input = { catalog, artifactsById: new Map<string, never>(), records: [{ revision: 2, record: { ...record,
                secretBindings: { ...(source === 'legacy' ? { OTHER: otherPersonal } : {}), TOKEN: 'happier:shared-secret:v1:new' } } }],
                expectedMode: 'plain' as const, savedSecretRevisions: [{ resourceId: 'new', expectedRevision: 1 }] };
            return prepareProfileRecordMutationsInContext(context, input);
        });
        await expect(prepare()).resolves.toMatchObject([{ operation: 'import', expectedRevision: 2,
            referencedSavedSecretIds: [otherPersonal, 'happier:shared-secret:v1:new'],
            savedSecretRevisions: [{ resourceId: 'new', expectedRevision: 1 }] }]);
        sourceRaw = {};
        await expect(prepare()).resolves.toMatchObject([{ operation: 'update', expectedRevision: 2 }]);
    });
    /** One 0.2 Account whose Settings document still holds its Saved Secret; nothing has been imported yet. */
    async function openLegacySecretHome(mode: 'plain' | 'e2ee', retained: Readonly<Record<string, unknown>> = {}, movedServers?: McpServerCatalogV1,
        observePendingMachineRead?: () => void, competingSettingsWrite?: () => boolean, refuseUpgrade?: () => boolean,
        startsWithReleasedBearer = false, loseCommitResponse = false, existingRows: readonly ProfileRowV1[] = []) {
        const material = mode === 'e2ee' ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(4) } : null;
        const secret = { id: 'legacy-token', name: 'Legacy token', kind: 'token',
            encryptedValue: material ? { _isSecretValue: true,
                encryptedValue: encryptSecretStringV1('fixture-private', deriveSettingsSecretsKeySetV1(material).writeKey,
                    length => new Uint8Array(length).fill(12)) }
                : { _isSecretValue: true, value: 'fixture-private' }, createdAt: 1, updatedAt: 2 };
        sourceRaw = { secrets: [secret], secretBindingsByProfileId: { 'builtin-default': { TOKEN: secret.id } },
            futureSibling: { preserve: true }, actionsSettingsV1: promotionActionsSettings, ...retained };
        let version = 4;
        let rows: ProfileRowV1[] = [...existingRows];
        let transfer: ProfileTransferRowReadResponseV1 = { status: 'absent' };
        const seal = { writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), randomBytes: (length: number) => new Uint8Array(length).fill(11) };
        let mcpRow: unknown = movedServers ? { status: 'present', revision: 0,
            content: sealMcpServerCatalogContentV1({ ...seal, mode, material, catalog: movedServers }) } : { status: 'absent' };
        const contentKeyFingerprint = material ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) : null;
        const rawEnvelope = () => !material ? { t: 'plain', v: sourceRaw } : { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: sourceRaw,
                randomBytes: length => new Uint8Array(length).fill(11) }) };
        const committed: (ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse> | ReturnType<typeof AccountSettingsUpgradeInputV1Schema.parse>)[] = [];
        const upgradeRequests: string[] = [];
        const serverIdentityId = 'srv_profile_home_a';
        const ownerRecipientCensus = material ? createOwnerRecipientCensusBoundary({
            homeId: serverIdentityId, accountId: scope.accountId, recoverySecret: material.secret }) : null;
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if ([NOTIFICATION_CHANNELS_ROUTE_V1, ACP_CATALOG_ROWS_ROUTE_V1, MCP_SERVER_CATALOG_ROWS_ROUTE_V1,
                PROFILE_ROWS_ROUTE_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1,
                '/v1/account/saved-secrets/resources/promote'].some(route => path === route || path.startsWith(`${route}/`))) {
                upgradeRequests.push(path);
            }
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: scope.accountId,
                ...(observePendingMachineRead ? { pendingMachineContentRootIds: ['upgrade-machine'] } : {}) });
            if (path === buildMachineContentRootUpgradePathV1('upgrade-machine') && observePendingMachineRead) {
                observePendingMachineRead();
                return Response.json({}, { status: 409 });
            }
            if (path === '/v1/account/encryption/currentness') return Response.json({
                ...createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: version }), mode, contentKeyFingerprint,
                recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' },
            });
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId } } }));
            if (`${path}${new URL(String(url)).search}` === PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH && ownerRecipientCensus) return ownerRecipientCensus(init);
            if (path === '/v2/account/settings' && init?.method === 'POST') {
                const update = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                if (update.expectedVersion !== version) return Response.json({ success: false, error: 'version-mismatch', currentVersion: version, currentContent: rawEnvelope() });
                sourceRaw = update.content?.t === 'plain' ? AccountSettingsPersistedObjectSchema.parse(update.content.v)
                    : AccountSettingsPersistedObjectSchema.parse(openAccountScopedBlobCiphertext({ kind: 'account_settings', material: material!, ciphertext: update.content!.c })?.value);
                return Response.json({ success: true, version: ++version });
            }
            if (path === '/v2/account/settings') return Response.json({ version, content: rawEnvelope() });
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_TRANSFER_ROUTE_V1 && init?.method === 'POST') {
                const mutation = ProfileTransferMutationV1Schema.parse(JSON.parse(String(init.body)));
                if (mutation.operation === 'prepare') rows = mutation.imports.map(row => ({ id: row.id, revision: 0, content: row.content }));
                const revision = transfer.status === 'present' ? transfer.revision + 1 : 0;
                transfer = { status: 'present', revision, content: mutation.content };
                return Response.json({ status: 'updated', revision, cursor: revision });
            }
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(transfer);
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ ...page, rows, transferControl: transfer });
            if (path === '/v1/artifacts') return emptyArtifactListFixture(String(url));
            if (path === '/v1/account/saved-secrets/resources') return readSecretMetadataFixture();
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: secretResources });
            if (path === '/v1/account/saved-secrets/resources/promote' && init?.method === 'POST') {
                const request: unknown = JSON.parse(String(init.body));
                const upgrade = AccountSettingsUpgradeInputV1Schema.safeParse(request);
                if (upgrade.success) {
                    if (startsWithReleasedBearer && new Headers(init.headers).get('Authorization') === `Bearer ${credentialsFor('a').token}`) {
                        return Response.json({ error: 'present_user_required' }, { status: 403 });
                    }
                    if (refuseUpgrade?.()) return Response.json({ error: 'settings_invalid' }, { status: 400 });
                    const mutation = upgrade.data;
                    if (competingSettingsWrite?.()) {
                        sourceRaw = { ...sourceRaw, futureSibling: { competingEdit: true } };
                        version++;
                        return Response.json({ error: 'settings_conflict' }, { status: 409 });
                    }
                    if (mutation.expectedSettingsVersion !== version) return Response.json({ error: 'settings_conflict' }, { status: 409 });
                    if (mutation.catalogMutations?.mcp) mcpRow = { status: 'present', revision: 0, content: mutation.catalogMutations.mcp.content };
                    rows = [...rows, ...mutation.profileMutations.map(row => ({ id: row.id, revision: 0, content: row.content }))];
                    sourceRaw = mutation.nextSettings.t === 'plain' ? mutation.nextSettings.v
                        : AccountSettingsPersistedObjectSchema.parse(openAccountScopedBlobCiphertext({
                            kind: 'account_settings', material: material!, ciphertext: mutation.nextSettings.c,
                        })?.value);
                    for (const resource of mutation.savedSecrets) {
                        const envelope = resource.keyEnvelopes?.[0];
                        secretResources.push({ resourceId: resource.resourceId, encryptionMode: mode,
                            storedContent: resource.storedContent, recipientEnvelope: envelope ? {
                                encryptedDataKey: envelope.encryptedDataKey,
                                recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                            } : null,
                            entry: { ref: `happier:shared-secret:v1:${resource.resourceId}`, source: 'shared_resource', relationship: 'owner',
                                ownerAccountId: scope.accountId, name: resource.displayName, kind: resource.kind, revision: 1, materialStatus: 'ready',
                                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
                    }
                    committed.push(mutation);
                    version++;
                    if (loseCommitResponse) throw new Error('fixture_response_lost_after_commit');
                    return Response.json({ settingsVersion: version });
                }
                const mutation = SharedSavedSecretPromoteInputV1Schema.parse(request);
                expect(mutation.expectedSettingsVersion).toBe(version);
                expect(mutation.referenceCensus).toMatchObject({ accountMode: mode, profileTransferRevision: 'absent',
                    profiles: { referenceGuardRevision: 3, rows: [] }, remoteHosts: { revision: 'absent', resourceRefs: [] },
                    catalogs: { mcp: movedServers ? 0 : 'absent', acp: 'absent', providerConnections: 'absent',
                        connectedConfigurations: 'absent', connectedPurposes: 'absent' } });
                if (mutation.catalogMutations?.mcp) mcpRow = { status: 'present', revision: 1, content: mutation.catalogMutations.mcp.content };
                expect(mutation.profileMutations).toEqual([]);
                if (mutation.nextSettings?.t === 'plain') sourceRaw = mutation.nextSettings.v;
                else if (mutation.nextSettings?.t === 'encrypted') {
                    if (!material) throw new Error('fixture_requires_e2ee_material');
                    sourceRaw = AccountSettingsPersistedObjectSchema.parse(
                        openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: mutation.nextSettings.c })?.value);
                }
                else throw new Error('fixture_requires_settings');
                committed.push(mutation);
                const envelope = mutation.keyEnvelopes?.[0];
                secretResources.push({ resourceId: mutation.resourceId, encryptionMode: mode,
                    storedContent: mutation.storedContent, recipientEnvelope: envelope ? {
                        encryptedDataKey: envelope.encryptedDataKey,
                        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                    } : null,
                    entry: { ref: `happier:shared-secret:v1:${mutation.resourceId}`, source: 'shared_resource', relationship: 'owner',
                        name: secret.name, kind: secret.kind, revision: 1, materialStatus: 'ready',
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
                return Response.json({ resourceId: mutation.resourceId, settingsVersion: ++version });
            }
            if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method !== 'POST') return Response.json(mcpRow);
                mcpRow = { status: 'present', revision: 0, content: McpServerCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body))).content };
                return Response.json({ status: 'updated', revision: 0, cursor: 1 });
            }
            const referenceCatalog = readAbsentReferenceCatalogFixture(path, init);
            if (referenceCatalog) return referenceCatalog;
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        const signedCredentials = observePendingMachineRead ? { token: `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId,
            sid: 'fixture-sign-in', tokenEpoch: 0, provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature` }
            : credentialsFor('a');
        const credentials = startsWithReleasedBearer ? credentialsFor('a') : signedCredentials;
        const secretForSignIn = material ? Buffer.from(material.secret).toString('base64url') : null;
        await reconnectIdentifiedHomeA(secretForSignIn ? { ...credentials, secret: secretForSignIn } : credentials);
        getStorage().getState().applySettingsForScope(scope, {
            ...getStorage().getState().settings, actionsSettingsV1: promotionActionsSettings,
        }, 4);
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'personal-saved-secret', secretId: secret.id } });
        const resourceRef = `happier:shared-secret:v1:${resourceId}`;
        async function replaceReleasedSignIn() {
            if (!secretForSignIn) throw new Error('Expected released Account key in the fixture');
            expect(await TokenStorage.commitHomeKeyChallengeRenewal('https://profile-home-a.example.test',
                { serverId: scope.serverId }, { token: credentials.token, secret: secretForSignIn }, signedCredentials.token)).toBe(true);
        }
        return { committed, resourceRef, upgradeRequests, replaceReleasedSignIn, reopen: () => reconnectIdentifiedHomeA(material
            ? { ...credentials, secret: Buffer.from(material.secret).toString('base64url') } : credentials) };
    }
    it('opens an Account with only empty and default sources without reading any upgrade rows', async () => {
        const { upgradeRequests } = await openLegacySecretHome('plain', {
            secrets: [], profiles: [], secretBindingsByProfileId: {}, notificationsSettingsV1: DEFAULT_NOTIFICATIONS_SETTINGS_V1,
            mcpServersSettingsV1: { v: 1, strictMode: false, bindings: [], servers: [] },
            acpCatalogSettingsV1: { v: 2, backends: [] },
            connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {} },
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(upgradeRequests).toEqual([]);
    });
    it('opens the Account when the Home refuses conversion and tries its preserved Settings at the next opening', async () => {
        let refuse = true;
        const { committed, upgradeRequests, reopen } = await openLegacySecretHome('plain', {}, undefined, undefined, undefined, () => refuse);
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        await vi.waitFor(() => expect(getStorage().getState().accountSettingsSyncStatus.state).toBe('synced'));
        expect(readAccountSettingsUpgradeFailure(scope)).toBe('refused');
        expect(sourceRaw.secrets).toHaveLength(1);
        expect(upgradeRequests.filter(path => path.endsWith('/promote'))).toHaveLength(1);
        refuse = false;
        await reopen();
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(readAccountSettingsUpgradeFailure(scope)).toBeNull();
        expect(sourceRaw).not.toHaveProperty('secrets');
    });
    it.each(['before', 'after'] as const)('opens despite transport interruption %s the commit and recovers on reopening', async interrupted => {
        let transportAvailable = interrupted === 'after';
        const { committed, upgradeRequests, reopen, resourceRef } = await openLegacySecretHome('plain', {}, undefined, undefined,
            undefined, () => {
                if (!transportAvailable) throw new Error('fixture_connection_closed_before_commit');
                return false;
            }, false, interrupted === 'after');
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(readAccountSettingsUpgradeFailure(scope)).toBe('unavailable');
        expect(committed).toHaveLength(interrupted === 'before' ? 0 : 1);
        expect(Object.hasOwn(sourceRaw, 'secrets')).toBe(interrupted === 'before');
        transportAvailable = true;
        await reopen();
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(readAccountSettingsUpgradeFailure(scope)).toBeNull();
        expect(committed).toHaveLength(1);
        expect(upgradeRequests.filter(path => path.endsWith('/promote'))).toHaveLength(interrupted === 'before' ? 2 : 1);
        const { readSavedSecretReferenceInContext } = await import('./apiSavedSecretCatalog');
        await expect(withProfileAccount(scope, undefined, context => readSavedSecretReferenceInContext(context, resourceRef)))
            .resolves.toEqual({ ok: true, revision: 1, value: 'fixture-private' });
    });
    it.each(['plain', 'e2ee'] as const)('opens a released Profile and MCP server with their Saved Secret without opening Secrets (%s)', async mode => {
        const retainedProfilesAtMachineRead: unknown[] = [];
        const { committed, resourceRef } = await openLegacySecretHome(mode, {
            profiles: [{ id: 'work', name: 'Work', environmentVariables: [], compatibility: { claude: true, codex: true, gemini: true },
                envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }], isBuiltIn: false, createdAt: 1, updatedAt: 1, version: '1.0.0' }],
            secretBindingsByProfileId: { work: { TOKEN: 'legacy-token' } },
            mcpServersSettingsV1: { v: 1, strictMode: false, bindings: [], servers: [{ id: 'server', name: 'server', transport: 'stdio',
                stdio: { command: 'echo', args: [] }, env: { TOKEN: { t: 'savedSecret', secretId: 'legacy-token' } }, createdAt: 1, updatedAt: 1 }] },
        }, undefined, mode === 'e2ee' ? () => { retainedProfilesAtMachineRead.push(sourceRaw.profiles); } : undefined);
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        await vi.waitFor(() => {
            const status = getStorage().getState().accountSettingsSyncStatus;
            expect(status.state, 'message' in status ? status.message : undefined).toBe('synced');
            expect(committed).toHaveLength(1);
        });
        const profile = await readProfileCatalogProjection(scope);
        expect(profile).toMatchObject({ source: 'destination', catalog: { status: 'ready',
            records: [{ record: { id: 'work', secretBindings: { TOKEN: resourceRef } } }] } });
        expect(await readMcpServerCatalog(scope)).toMatchObject({ status: 'ready', authority: 'active',
            catalog: { servers: [{ env: { TOKEN: { t: 'savedSecret', secretId: resourceRef } } }] } });
        expect(committed).toHaveLength(1);
        expect(committed[0]).toMatchObject({ profileMutations: [{ id: 'work' }], catalogMutations: { mcp: {} } });
        expect(sourceRaw).not.toHaveProperty('profiles');
        expect(sourceRaw).not.toHaveProperty('mcpServersSettingsV1');
        expect(sourceRaw.secrets ?? []).toEqual([]);
        if (mode === 'e2ee') await vi.waitFor(() => expect(retainedProfilesAtMachineRead).toEqual([undefined]));
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const context = await captureLazyActionAccountContext(scope.serverId);
        try {
            expect(await savedSecretCatalogApi.readSavedSecretReferenceInContext(context, resourceRef)).toMatchObject({
                ok: true, value: 'fixture-private',
            });
        } finally { context.dispose(); }
    });
    it('converts when the released bearer is exchanged during the first App opening, before Machine delivery', async () => {
        const observed: unknown[] = [];
        const { committed, replaceReleasedSignIn } = await openLegacySecretHome('e2ee', {}, undefined,
            () => observed.push(sourceRaw.secrets ?? []), undefined, undefined, true);
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        expect(committed).toHaveLength(0);
        expect(observed).toEqual([]);
        await replaceReleasedSignIn();
        await vi.waitFor(() => {
            expect(committed).toHaveLength(1);
            expect(observed).toEqual([[]]);
        });
    });
    it('keeps a computer waiting for its key only until the sync after a competing Settings write', async () => {
        const observed: unknown[] = [];
        let allowConversion = false;
        const { committed } = await openLegacySecretHome('e2ee', {}, undefined,
            () => observed.push(sourceRaw.secrets ?? []), () => !allowConversion);
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(readAccountSettingsUpgradeFailure(scope)).toBe('changed'));
        expect(observed).toEqual([]);
        allowConversion = true;
        // The other device's write wakes this App; the person does not open anything again.
        const settingsSync: unknown = Reflect.get(getSyncSingleton(), 'settingsSync');
        Reflect.apply(Reflect.get(Object(settingsSync), 'invalidate'), settingsSync, []);
        await vi.waitFor(() => {
            expect(observed).toEqual([[]]);
            expect(committed).toHaveLength(1);
        });
        expect(readAccountSettingsUpgradeFailure(scope)).toBeNull();
        expect(sourceRaw.futureSibling).toEqual({ competingEdit: true });
    });
    it('gives a computer its key when the Home refuses the conversion for good', async () => {
        const observed: unknown[] = [];
        const { committed } = await openLegacySecretHome('e2ee', {}, undefined,
            () => observed.push('key requested'), undefined, () => true);
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(readAccountSettingsUpgradeFailure(scope)).toBe('refused'));
        await vi.waitFor(() => expect(observed).toEqual(['key requested']));
        expect(committed).toHaveLength(0);
        expect(sourceRaw.secrets).toHaveLength(1);
    });
    it('converts the first readable of two secrets with one id and names the other', async () => {
        const entry = (name: string, value: Record<string, unknown>, updatedAt: number) => ({ id: 'twice', name, kind: 'token',
            createdAt: 1, updatedAt, encryptedValue: { _isSecretValue: true, ...value } });
        const closed = entry('Cannot open', { encryptedValue: { t: 'unrecognized', c: 'opaque' } }, 1);
        const second = entry('Second', { value: 'second-value' }, 2);
        const third = entry('Third', { value: 'third-value' }, 3);
        const { committed } = await openLegacySecretHome('plain', { secrets: [closed, second, third], secretBindingsByProfileId: {} });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(committed[0]).toMatchObject({ savedSecrets: [{ displayName: 'Second' }] });
        expect(sourceRaw.secrets).toEqual([closed, third]);
        expect(getSavedSecretCatalogSnapshot(getActiveServerAccountScope()!)?.unreadableOlderSecrets).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Cannot open' }), expect.objectContaining({ name: 'Third' })]));
    });
    it('keeps the 0.3 secret and Profile a person already has and only retires the older copies', async () => {
        const profile = AIBackendProfileSchema.parse({ id: 'work', name: 'Older name', createdAt: 1, updatedAt: 1 });
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'personal-saved-secret', secretId: 'legacy-token' } });
        const content = { v: 1 as const, name: 'Rotated in 0.3', kind: 'token' as const, value: 'rotated-value' };
        secretResources.push({ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }),
            entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'owner',
                ownerAccountId: scope.accountId, name: content.name, kind: 'token', revision: 3, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
        const current = { id: 'work', revision: 4, content: { t: 'plain' as const, v: { v: 1 as const, id: 'work', enabled: true, promptStack: [], skillSeeds: [],
            secretBindings: {}, definition: { kind: 'legacy' as const, profile: { ...profile, name: 'Newer name' } } } } };
        const { committed } = await openLegacySecretHome('plain', { profiles: [profile, { ...profile, id: 'second' }],
            secretBindingsByProfileId: { second: { TOKEN: 'legacy-token' } } }, undefined, undefined, undefined, undefined, false, false, [current]);
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(committed[0]).toMatchObject({ savedSecrets: [], profileMutations: [{ id: 'second',
            savedSecretRevisions: [{ resourceId, expectedRevision: 3 }] }] });
        expect(sourceRaw.secrets ?? []).toEqual([]);
        expect(sourceRaw.profiles ?? []).toEqual([]);
        expect(await readProfileCatalogProjection(scope)).toMatchObject({ catalog: { records: expect.arrayContaining([
            expect.objectContaining({ record: expect.objectContaining({ id: 'work',
                definition: expect.objectContaining({ profile: expect.objectContaining({ name: 'Newer name' }) }) }) })]) } });
    });
    it('moves a custom-endpoint Profile and a built-in Azure one as rows the guided review finds', async () => {
        const company = AIBackendProfileSchema.parse({ id: 'company', name: 'Company', createdAt: 1, updatedAt: 1, environmentVariables: [
            { name: 'ANTHROPIC_BASE_URL', value: 'https://company.example', isSecret: false },
            { name: 'ANTHROPIC_MODEL', value: 'company-model', isSecret: false }],
            envVarRequirements: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', required: true }] });
        const { committed, resourceRef } = await openLegacySecretHome('plain', { profiles: [company], favoriteProfiles: ['company'],
            secretBindingsByProfileId: { company: { ANTHROPIC_AUTH_TOKEN: 'legacy-token' }, 'azure-openai': { AZURE_OPENAI_API_KEY: 'legacy-token' } } });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(sourceRaw.profiles ?? []).toEqual([]);
        expect(sourceRaw.secretBindingsByProfileId ?? {}).toEqual({});
        expect(await readProfileCatalogProjection(scope)).toMatchObject({ catalog: { records: expect.arrayContaining([
            expect.objectContaining({ record: expect.objectContaining({ id: 'company', secretBindings: { ANTHROPIC_AUTH_TOKEN: resourceRef },
                definition: { kind: 'legacy', profile: expect.objectContaining({ environmentVariables: company.environmentVariables }) } }) }),
            expect.objectContaining({ record: expect.objectContaining({ id: 'azure-openai', secretBindings: { AZURE_OPENAI_API_KEY: resourceRef } }) }),
        ]) } });
        expect(committed[0]).toMatchObject({ catalogMutations: { providerConnections: { content: { t: 'plain',
            v: { migration: { pendingCustomProfileIds: ['company'] } } } } } });
        const { readRetainedAccountSettingsUpgradeItems } = await import('@/sync/engine/settings/accountSettingsUpgradeOpening');
        expect(readRetainedAccountSettingsUpgradeItems(getActiveServerAccountScope())).toEqual([]);
    });
    it.each(['plain', 'e2ee'] as const)('removes the converted secret from the earlier Settings the Home keeps (%s)', async mode => {
        const { committed } = await openLegacySecretHome(mode);
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        const [upgrade] = committed;
        if (!upgrade || !('settingsHistory' in upgrade) || !upgrade.settingsHistory) throw new Error('Expected history rewrites');
        expect(upgrade.settingsHistory.mutations.map(entry => entry.version)).toEqual([4]);
        const { operation } = upgrade.settingsHistory.mutations[0]!.mutation;
        if (operation.kind !== 'normalize' || !operation.content) throw new Error('Expected a rewritten version');
        const rewritten = operation.content.t === 'plain' ? operation.content.v : openAccountScopedBlobCiphertext({ kind: 'account_settings',
            material: { type: 'legacy', secret: new Uint8Array(32).fill(4) }, ciphertext: operation.content.c })?.value;
        expect(rewritten).toMatchObject({ secrets: [], futureSibling: { preserve: true } });
    });
    it('moves the custom Agents beside one whose secret cannot be opened, and names that one', async () => {
        const backend = (id: string, secretId?: string) => ({ id, name: id, title: id, command: id, args: [],
            env: secretId ? { TOKEN: { t: 'savedSecret', secretId } } : {}, createdAt: 1, updatedAt: 1 });
        const lost = { id: 'lost', name: 'Lost', kind: 'token', createdAt: 1, updatedAt: 1,
                encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'unrecognized', c: 'opaque' } } };
        const { committed } = await openLegacySecretHome('plain', { secrets: [lost], secretBindingsByProfileId: {},
            acpCatalogSettingsV1: { v: 2, backends: [backend('broken', 'lost'), backend('good'), backend('forgotten', 'deleted-in-0.2')] } });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(committed[0]).toMatchObject({ catalogMutations: { acp: { content: { t: 'plain', v: { definitions: [{ id: 'good' }] } } } } });
        expect(sourceRaw.acpCatalogSettingsV1).toEqual({ v: 2, backends: [backend('broken', 'lost'), backend('forgotten', 'deleted-in-0.2')] });
        const signedInScope = getActiveServerAccountScope()!;
        const { readRetainedAccountSettingsUpgradeItems } = await import('@/sync/engine/settings/accountSettingsUpgradeOpening');
        const items = readRetainedAccountSettingsUpgradeItems(signedInScope);
        expect(items).toMatchObject([{ kind: 'acp', id: 'broken', reason: 'secret-unavailable' }, { kind: 'acp', id: 'forgotten', reason: 'secret-unavailable' }]);
        const { deleteRetainedAccountSettingsUpgradeItem } = await import('@/sync/engine/settings/upgradeAccountSettings');
        await expect(deleteRetainedAccountSettingsUpgradeItem(signedInScope, items[0]!)).resolves.toBe(true);
        expect(sourceRaw.acpCatalogSettingsV1).toEqual({ v: 2, backends: [backend('forgotten', 'deleted-in-0.2')] });
    });
    it('names a Voice key it cannot open and deletes it when asked', async () => {
        const { committed } = await openLegacySecretHome('plain', { secretBindingsByProfileId: {}, voice: { providerId: 'realtime_elevenlabs',
            adapters: { realtime_elevenlabs: { billingMode: 'byo', byo: { agentId: 'kept-agent',
                apiKey: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'b3BhcXVl' } } } } } } });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        const signedInScope = getActiveServerAccountScope()!;
        const { readRetainedAccountSettingsUpgradeItems } = await import('@/sync/engine/settings/accountSettingsUpgradeOpening');
        const items = readRetainedAccountSettingsUpgradeItems(signedInScope);
        expect(items).toMatchObject([{ kind: 'voice', id: 'voice:realtime_elevenlabs:api_key', reason: 'secret-unavailable' }]);
        const { deleteRetainedAccountSettingsUpgradeItem } = await import('@/sync/engine/settings/upgradeAccountSettings');
        await expect(deleteRetainedAccountSettingsUpgradeItem(signedInScope, items[0]!)).resolves.toBe(true);
        expect(JSON.stringify(sourceRaw)).not.toContain('b3BhcXVl');
        expect(JSON.stringify(sourceRaw)).toContain('kept-agent');
    });
    it.each(['lost key', 'unreadable format'] as const)('shows a retained unreadable secret (%s) after Account open without making Secrets import', async failure => {
        const name = 'Unreadable older secret';
        const unreadable = { id: 'unreadable-token', name, kind: 'token', createdAt: 1, updatedAt: 2,
            encryptedValue: { _isSecretValue: true, encryptedValue: failure === 'unreadable format'
                ? { t: 'unrecognized', c: 'opaque' }
                : encryptSecretStringV1('synthetic-value',
                deriveSettingsSecretsKeySetV1({ type: 'legacy', secret: new Uint8Array(32).fill(41) }).writeKey,
                length => new Uint8Array(length).fill(12)) } };
        const { committed } = await openLegacySecretHome('e2ee', { secrets: [
            { id: 'ready-token', name: 'Ready', kind: 'token', createdAt: 1, updatedAt: 2,
                encryptedValue: { _isSecretValue: true, value: 'ready-value' } },
            unreadable,
        ], secretBindingsByProfileId: {} });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(sourceRaw.secrets).toEqual([unreadable]);
        const signedInScope = getActiveServerAccountScope()!;
        await vi.waitFor(() => {
            expect(getSavedSecretCatalogSnapshot(signedInScope)?.unreadableOlderSecrets).toMatchObject([{ secretId: unreadable.id, updatedAt: 2, name }]);
        });
        await refreshSavedSecretCatalog(signedInScope);
        expect(committed).toHaveLength(1);
        expect(getSavedSecretCatalogSnapshot(signedInScope)?.unreadableOlderSecrets).toMatchObject([{ secretId: unreadable.id }]);
        const { deleteUnreadableOlderSecret } = await import('@/sync/ops/settings/savedSecretDeletion');
        await deleteUnreadableOlderSecret(signedInScope, { secretId: unreadable.id, updatedAt: 1, name });
        expect(sourceRaw.secrets).toEqual([unreadable]);
        expect(getSavedSecretCatalogSnapshot(signedInScope)?.unreadableOlderSecrets).toMatchObject([{ secretId: unreadable.id }]);
        await deleteUnreadableOlderSecret(signedInScope, { secretId: unreadable.id, updatedAt: 2, name });
        expect(sourceRaw.secrets ?? []).toEqual([]);
        expect(getSavedSecretCatalogSnapshot(signedInScope)?.unreadableOlderSecrets).toMatchObject([]);
    });
    it('keeps a released DeepSeek Preset whole with its Saved Secret while the computer values are unknown', async () => {
        const { committed } = await openLegacySecretHome('plain', {
            secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'legacy-token' } },
            favoriteProfiles: ['deepseek'],
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'personal-saved-secret', secretId: 'legacy-token' } });
        expect(committed[0]).toMatchObject({ operation: 'settings-upgrade', savedSecrets: [{ resourceId }], catalogMutations: {} });
        expect(await readProfileCatalogProjection(scope)).toMatchObject({ catalog: { records: [{ record: {
            id: 'deepseek', enabled: true,
            secretBindings: { DEEPSEEK_AUTH_TOKEN: formatSharedSavedSecretRefV1(resourceId) },
            definition: { kind: 'legacy', profile: { defaultBackendTargetKey: 'agent:happier.agent.claude/claude',
                environmentVariables: expect.arrayContaining([
                    { name: 'ANTHROPIC_BASE_URL', value: '${DEEPSEEK_BASE_URL:-https://api.deepseek.com/anthropic}' },
                    { name: 'ANTHROPIC_AUTH_TOKEN', value: '${DEEPSEEK_AUTH_TOKEN}' },
                    { name: 'ANTHROPIC_MODEL', value: '${DEEPSEEK_MODEL:-deepseek-reasoner}' },
                ]) } },
        } }] } });
        expect(sourceRaw.secretBindingsByProfileId).toBeUndefined();
    });
    it('converts the released Machine reach rule at Account open without reading any catalogs', async () => {
        const retainedPolicy = { v: 1, allowEnvironmentVariables: false };
        const { committed, upgradeRequests } = await openLegacySecretHome('plain', {
            secrets: [], secretBindingsByProfileId: {},
            sessionAgentSpawnPolicyV1: { ...retainedPolicy, allowCrossMachine: false },
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(committed).toHaveLength(1);
        expect(committed[0]).toMatchObject({ operation: 'settings-upgrade', machineDriveReach: { kind: 'own_machine' },
            savedSecrets: [], profileMutations: [] });
        expect(sourceRaw.sessionAgentSpawnPolicyV1).toEqual(retainedPolicy);
        expect(upgradeRequests).toEqual(['/v1/account/saved-secrets/resources/promote']);
    });
    it('converts an Agent default and a signed webhook during the same Account open', async () => {
        const { committed } = await openLegacySecretHome('plain', {
            connectedServicesDefaultAuthByAgentIdV1: { v: 1, bindingsByAgentId: {
                codex: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'group', groupId: 'work-pool' } } },
            } },
            notificationChannelsV1: [{ kind: 'webhook', id: 'legacy-webhook', url: 'https://fixture.example.test/webhook',
                signingSecret: { _isSecretValue: true, value: 'synthetic-signing-secret' } }],
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(committed[0]).toMatchObject({ operation: 'settings-upgrade', savedSecrets: expect.arrayContaining([
            expect.objectContaining({ displayName: 'Webhook signing secret' }),
        ]), catalogMutations: { connectedPurposes: { content: { t: 'plain', v: { key: 'purposes', value: {
            bindings: [{ target: { kind: 'group', groupId: 'work-pool' } }],
        } } } } }, notificationChannelMutation: { content: { t: 'plain', v: { channels: [
            { id: 'legacy-webhook', signingSecretRef: expect.stringMatching(/^happier:shared-secret:v1:/) },
        ] } } } });
        expect(sourceRaw).not.toHaveProperty('connectedServicesDefaultAuthByAgentIdV1');
        expect(sourceRaw).not.toHaveProperty('notificationChannelsV1');
    });
    it('keeps an unreadable webhook visible and deletable while its working neighbor converts', async () => {
        const lost = { kind: 'webhook', id: 'lost-signing-key', url: 'https://fixture.example.test/lost',
            signingSecret: { _isSecretValue: true, encryptedValue: encryptSecretStringV1('synthetic-value',
                deriveSettingsSecretsKeySetV1({ type: 'legacy', secret: new Uint8Array(32).fill(41) }).writeKey,
                length => new Uint8Array(length).fill(12)) } };
        const malformed = { kind: 'webhook', id: 'invalid-webhook', url: 'invalid' };
        const good = { kind: 'webhook', id: 'working-webhook', url: 'https://fixture.example.test/good' };
        const { committed } = await openLegacySecretHome('e2ee', {
            secrets: [], secretBindingsByProfileId: {}, notificationChannelsV1: [lost, good, malformed],
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(committed).toHaveLength(1);
        expect(committed[0]).toMatchObject({ notificationChannelMutation: { content: { t: 'encrypted' } } });
        expect(sourceRaw.notificationChannelsV1).toEqual([lost, malformed]);
        const signedInScope = getActiveServerAccountScope()!;
        const { readRetainedAccountSettingsUpgradeItems } = await import('@/sync/engine/settings/accountSettingsUpgradeOpening');
        const items = readRetainedAccountSettingsUpgradeItems(signedInScope);
        expect(items).toMatchObject([
            { kind: 'notification', id: lost.id, reason: 'secret-unavailable' },
            { kind: 'notification', id: malformed.id, reason: 'unreadable' },
        ]);
        const { deleteRetainedAccountSettingsUpgradeItem } = await import('@/sync/engine/settings/upgradeAccountSettings');
        await expect(deleteRetainedAccountSettingsUpgradeItem(signedInScope, items[0]!)).resolves.toBe(true);
        expect(sourceRaw.notificationChannelsV1).toEqual([malformed]);
        expect(readRetainedAccountSettingsUpgradeItems(signedInScope)).toMatchObject([{ id: malformed.id }]);
        expect(committed).toHaveLength(1);
    });
    it('moves a released custom ACP backend with its Saved Secret on Account open', async () => {
        const { committed, resourceRef } = await openLegacySecretHome('plain', {
            secretBindingsByProfileId: {},
            acpCatalogSettingsV1: { v: 2, backends: [{ id: 'my-acp', name: 'my-acp', title: 'My ACP', command: 'my-acp', args: [],
                env: { TOKEN: { t: 'savedSecret', secretId: 'legacy-token' } }, createdAt: 1, updatedAt: 1 }] },
        });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(committed[0]).toMatchObject({ operation: 'settings-upgrade', catalogMutations: { acp: { content: { t: 'plain',
            v: { definitions: [{ id: 'my-acp', env: { TOKEN: { t: 'savedSecret', secretId: resourceRef } } }] } } } } });
        expect(sourceRaw).not.toHaveProperty('acpCatalogSettingsV1');
    });
    it.each(['inline', 'saved'] as const)('moves the released OpenAI-compatible Voice provider and its %s key during Account open', async origin => {
        const key = { _isSecretValue: true as const, value: 'synthetic-key' };
        const secretId = 'voice:openai_compat:chat_api_key';
        const { committed } = await openLegacySecretHome('plain', {
            secrets: origin === 'saved' ? [{ id: secretId, name: 'Voice key', kind: 'apiKey', encryptedValue: key,
                createdAt: 1, updatedAt: 2 }] : [],
            secretBindingsByProfileId: {},
            voice: { providerId: 'local_conversation', adapters: { local_conversation: {
                agent: { backend: 'openai_compat', openaiCompat: { chatBaseUrl: 'https://voice-test.example.test/v1',
                    chatModel: 'voice-main', commitModel: 'voice-commit', chatApiKey: key } },
            } } },
        });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'personal-saved-secret', secretId } });
        expect(committed[0]).toMatchObject({ operation: 'settings-upgrade', savedSecrets: [{ resourceId }],
            catalogMutations: { providerConnections: { referencedSavedSecretIds: [`happier:shared-secret:v1:${resourceId}`] } } });
        const [{ settingsParse }, { readLocalConversationVoiceSettings }] = await Promise.all([
            import('@/sync/domains/settings/settings'), import('@/sync/domains/settings/voiceSettings'),
        ]);
        expect(readLocalConversationVoiceSettings(settingsParse(sourceRaw).voice).agent.providerChat).toMatchObject({
            status: 'needs_selection', chatModelId: 'voice-main', commitModelId: 'voice-commit',
        });
        expect(sourceRaw).not.toHaveProperty('voice.adapters.local_conversation.agent.openaiCompat');
    });
    it('moves released inline Voice and inference keys in the same Account opening', async () => {
        const inlineKey = { _isSecretValue: true as const, value: 'synthetic-voice-key' };
        const { committed } = await openLegacySecretHome('plain', {
            inferenceOpenAIKey: 'synthetic-inference-key',
            voice: { providerId: 'realtime_elevenlabs', adapters: {
                realtime_elevenlabs: { billingMode: 'byo', byo: { apiKey: inlineKey, agentId: 'kept-agent' } },
            } },
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        expect(committed).toHaveLength(1);
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'personal-saved-secret', secretId: 'voice:realtime_elevenlabs:api_key' } });
        const inferenceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'legacy-inference-openai-key' } });
        const secretRef = formatSharedSavedSecretRefV1(resourceId);
        expect(committed[0]).toMatchObject({ operation: 'settings-upgrade', savedSecrets: expect.arrayContaining([
            expect.objectContaining({ resourceId }), expect.objectContaining({ resourceId: inferenceId }),
        ]) });
        expect(sourceRaw).not.toHaveProperty('inferenceOpenAIKey');
        expect(sourceRaw).not.toHaveProperty('voice.adapters.realtime_elevenlabs.byo.apiKey');
        expect(sourceRaw).toHaveProperty('voice.adapters.realtime_elevenlabs.byo.agentId', 'kept-agent');
        expect(sourceRaw).toHaveProperty('voiceSettingsV1.credentialBindings', expect.arrayContaining([
            expect.objectContaining({ credentialSlotId: 'api_key', credentialBindings: { account: { api_key: secretRef } } }),
        ]));
    });
    it('converts an inline Profile credential, moves a Profile whose secret was deleted and keeps one whose secret cannot be opened', async () => {
        const profile = { name: 'Work', compatibility: { claude: true, codex: true, gemini: true },
            envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }], isBuiltIn: false, createdAt: 1, updatedAt: 1, version: '1.0.0' };
        const missing = { ...profile, id: 'missing', environmentVariables: [] };
        const forgotten = { ...missing, id: 'forgotten' };
        const { committed } = await openLegacySecretHome('plain', {
            secrets: [{ id: 'lost', name: 'Lost', kind: 'token', createdAt: 1, updatedAt: 1,
                encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'unrecognized', c: 'opaque' } } }],
            profiles: [missing, forgotten, { ...profile, id: 'inline', environmentVariables: [{ name: 'TOKEN', value: 'synthetic-inline-value', isSecret: true }] }],
            secretBindingsByProfileId: { missing: { TOKEN: 'lost' }, forgotten: { TOKEN: 'deleted-secret' } },
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        expect(committed[0]).toMatchObject({ operation: 'settings-upgrade', profileMutations: [{ id: 'forgotten' }, { id: 'inline' }],
            savedSecrets: expect.arrayContaining([expect.objectContaining({ displayName: 'Work' })]) });
        expect(sourceRaw.profiles).toEqual([missing]);
        expect(sourceRaw.secretBindingsByProfileId).toEqual({ missing: { TOKEN: 'lost' } });
        const repair = await import('@/sync/engine/settings/upgradeAccountSettings');
        const signedInScope = getActiveServerAccountScope()!;
        const { readRetainedAccountSettingsUpgradeItems } = await import('@/sync/engine/settings/accountSettingsUpgradeOpening');
        expect(readRetainedAccountSettingsUpgradeItems(signedInScope)).toMatchObject([{ kind: 'profile', id: 'missing', reason: 'secret-unavailable' }]);
        await expect(repair.deleteRetainedAccountSettingsUpgradeItem(signedInScope, readRetainedAccountSettingsUpgradeItems(signedInScope)[0]!)).resolves.toBe(true);
        expect(sourceRaw.profiles).toEqual([]);
        expect(sourceRaw.secretBindingsByProfileId).toEqual({});
        expect(readRetainedAccountSettingsUpgradeItems(signedInScope)).toEqual([]);
        const context = await (await import('@/sync/ops/actions/actionAccountContext')).captureLazyActionAccountContext(scope.serverId);
        try {
            const result = await readProfileCatalogInContext(context);
            // The requirement keeps its name, so the person sees which secret is missing and a start refuses it by name.
            expect(result).toMatchObject({ status: 'ready', records: [{ record: { id: 'forgotten', secretBindings: {},
                definition: { profile: { envVarRequirements: [{ name: 'TOKEN', required: true }] } } } }, { record: { id: 'inline' } }] });
            if (result.status !== 'ready') throw new Error('Expected the converted Profile');
            const ref = result.records[1]?.record.secretBindings.TOKEN;
            if (!ref) throw new Error('Expected a Saved Secret reference');
            expect(await savedSecretCatalogApi.readSavedSecretReferenceInContext(context, ref)).toMatchObject({ ok: true, value: 'synthetic-inline-value' });
        } finally { context.dispose(); }
    });
    it.each(['plain', 'e2ee'] as const)('imports a Saved Secret once for secrets, Profiles and MCP servers opened together (%s)', async mode => {
        const { committed, resourceRef } = await openLegacySecretHome(mode, {
            profiles: [{ id: 'work', name: 'Work', environmentVariables: [], compatibility: { claude: true, codex: true, gemini: true },
                envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }], isBuiltIn: false, createdAt: 1, updatedAt: 1, version: '1.0.0' }],
            secretBindingsByProfileId: { work: { TOKEN: 'legacy-token' } },
            mcpServersSettingsV1: { v: 1, strictMode: false, bindings: [], servers: [{ id: 'server', name: 'server', transport: 'stdio',
                stdio: { command: 'echo', args: [] }, env: { TOKEN: { t: 'savedSecret', secretId: 'legacy-token' } }, createdAt: 1, updatedAt: 1 }] },
        });
        await Promise.all([refreshSavedSecretCatalog(scope), readProfileCatalogProjection(scope), readMcpServerCatalog(scope)]);
        expect(committed).toHaveLength(1);
        // A list that lost a race against another list's write settles on its next read.
        await vi.waitFor(async () => {
            expect(await readProfileCatalogProjection(scope)).toMatchObject({ source: 'destination',
                catalog: { records: [{ record: { secretBindings: { TOKEN: resourceRef } } }] } });
            expect(await readMcpServerCatalog(scope)).toMatchObject({ status: 'ready', authority: 'active',
                catalog: { servers: [{ env: { TOKEN: { t: 'savedSecret', secretId: resourceRef } } }] } });
        });
        expect(getSavedSecretCatalogSnapshot(scope)).toMatchObject({ status: 'ready' });
        expect(committed).toHaveLength(1);
    });
    it.each(['plain', 'e2ee'] as const)('moves an MCP server whose secret was deleted and keeps the one whose secret cannot be opened (%s)', async mode => {
        const server = (id: string, env: Record<string, unknown>) => ({ id, name: id, transport: 'stdio' as const,
            stdio: { command: 'echo', args: [] }, env, createdAt: 1, updatedAt: 1 });
        const broken = server('broken', { TOKEN: { t: 'savedSecret', secretId: 'lost' } });
        const lost = { id: 'lost', name: 'Lost', kind: 'token', createdAt: 1, updatedAt: 1,
                encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'unrecognized', c: 'opaque' } } };
        const { committed, resourceRef } = await openLegacySecretHome(mode, { secrets: [lost, { id: 'legacy-token', name: 'Legacy token', kind: 'token',
            createdAt: 1, updatedAt: 2, encryptedValue: { _isSecretValue: true, value: 'fixture-private' } }],
            mcpServersSettingsV1: { v: 1, strictMode: false, bindings: [], servers: [
            broken, server('forgotten', { TOKEN: { t: 'savedSecret', secretId: 'deleted-in-0.2' } }), server('uses-secret', { TOKEN: { t: 'savedSecret', secretId: 'legacy-token' } }), server('plain-server', {})] } });
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        const first = await readMcpServerCatalog(scope);
        expect(first).toMatchObject({ status: 'ready', authority: 'active', revision: 0, catalog: { servers: [
            { id: 'forgotten', env: { TOKEN: { t: 'savedSecret', secretId: 'deleted-in-0.2' } } },
            { id: 'uses-secret', env: { TOKEN: { t: 'savedSecret', secretId: resourceRef } } }, { id: 'plain-server' }] } });
        expect(await readMcpServerCatalog(scope)).toEqual(first);
        expect(sourceRaw.mcpServersSettingsV1).toMatchObject({ servers: [broken] });
        expect(committed).toHaveLength(1);
        const repair = await import('@/sync/engine/settings/upgradeAccountSettings');
        const signedInScope = getActiveServerAccountScope()!;
        const { readRetainedAccountSettingsUpgradeItems } = await import('@/sync/engine/settings/accountSettingsUpgradeOpening');
        expect(readRetainedAccountSettingsUpgradeItems(signedInScope)).toMatchObject([{ kind: 'mcp', id: 'broken', reason: 'secret-unavailable' }]);
        await expect(repair.deleteRetainedAccountSettingsUpgradeItem(signedInScope, readRetainedAccountSettingsUpgradeItems(signedInScope)[0]!)).resolves.toBe(true);
        expect(sourceRaw.mcpServersSettingsV1).toMatchObject({ servers: [] });
        expect(await readMcpServerCatalog(scope)).toEqual(first);
    });
    it('requires promotion before sealing explicit credential literals while allowing public values and resource-bound templates', async () => {
        const writes: ProfileRowMutationV1[] = [];
        secretResources = [{ resourceId: 'bound', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Bound', kind: 'token', value: 'fixture' } },
            entry: { ref: 'happier:shared-secret:v1:bound', source: 'shared_resource', relationship: 'owner',
                name: 'Bound', kind: 'token', revision: 2, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/saved-secrets/resources') return readSecretMetadataFixture();
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: secretResources });
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json(page);
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === '/v2/account/settings') return Response.json({ version: 4, content: { t: 'plain', v: {} } });
            if (path === PROFILE_RECORDS_ROUTE_V1 && init?.method === 'POST') {
                writes.push(ProfileRowMutationV1Schema.parse(JSON.parse(String(init.body))));
                return Response.json({ status: 'updated', revision: 3, cursor: 4, referenceGuardRevision: 4 });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        const profile = AIBackendProfileSchema.parse({ id: 'p', name: 'Credential', createdAt: 1, updatedAt: 2,
            environmentVariables: [{ name: 'TOKEN', value: 'fixture-literal', isSecret: true }] });
        const record = { ...page.rows[0].content.v, definition: { kind: 'legacy' as const, profile }, secretBindings: {} };
        await expect(writeProfileRecord(scope, { record, expectedRevision: 2, operation: 'update' }))
            .rejects.toMatchObject({ code: 'profile-secret-promotion-required' });
        const requiredRecord = { ...record, definition: { kind: 'legacy' as const, profile: AIBackendProfileSchema.parse({
            ...profile, environmentVariables: [{ name: 'TOKEN', value: 'fixture-literal', isSecret: false }],
            envVarRequirements: [{ name: 'TOKEN', kind: 'secret' }],
        }) } };
        await expect(writeProfileRecord(scope, { record: requiredRecord, expectedRevision: 2, operation: 'update' }))
            .rejects.toMatchObject({ code: 'profile-secret-promotion-required' });
        expect(writes).toEqual([]);
        await expect(withProfileAccount(scope, undefined, async context => {
            const catalog = await readProfileCatalogInContext(context, undefined, { readSourceBaseline: true });
            if (catalog.status !== 'ready') throw new Error(`fixture_catalog_${catalog.status}`);
            return prepareProfileRecordMutationsInContext(context, { catalog, artifactsById: new Map<string, never>(),
                records: [{ record, revision: 2 }], expectedMode: 'plain' });
        }))
            .rejects.toMatchObject({ code: 'profile-secret-promotion-required' });
        const publicRecord = { ...record, definition: { kind: 'legacy' as const, profile: { ...profile,
            environmentVariables: [{ name: 'TEAM_FLAG', value: 'public-value', isSecret: false }] } } };
        await expect(writeProfileRecord(scope, { record: publicRecord, expectedRevision: 2, operation: 'update' }))
            .resolves.toMatchObject({ status: 'updated' });
        const boundRecord = { ...record, definition: { kind: 'legacy' as const, profile: { ...profile,
            environmentVariables: [{ name: 'TOKEN', value: '${TOKEN}', isSecret: true }] } },
            secretBindings: { TOKEN: 'happier:shared-secret:v1:bound' } };
        await expect(writeProfileRecord(scope, { record: boundRecord, expectedRevision: 2, operation: 'update' }))
            .resolves.toMatchObject({ status: 'updated' });
        expect(writes).toHaveLength(2);
        await expect(withProfileAccount(scope, undefined, async context => {
            const catalog = await readProfileCatalogInContext(context, undefined, { readSourceBaseline: true });
            if (catalog.status !== 'ready') throw new Error(`fixture_catalog_${catalog.status}`);
            return prepareProfileRecordMutationsInContext(context, { catalog, artifactsById: new Map<string, never>(),
                records: [{ record: boundRecord, revision: 2 }], expectedMode: 'plain' });
        }))
            .resolves.toMatchObject([{ savedSecretRevisions: [{ resourceId: 'bound', expectedRevision: 2 }] }]);
    });
    it('refetches a demanded Profile catalog on the incumbent Account row wake without advancing Settings or loading a sibling Home', async () => {
        // Account connection starts its independent Settings bootstrap. Capture
        // the unchanged-version baseline only after that real HTTP read lands.
        await vi.waitFor(() => expect(getStorage().getState().settingsVersion).toBe(4));
        // This case measures catalog wakes, not Artifact definition availability.
        // Admit a genuine inline record through the same Profile HTTP boundary.
        const wakePage = { ...page, rows: [{ ...page.rows[0], content: { t: 'plain', v: ProfileRecordV1Schema.parse({
            ...page.rows[0].content.v,
            definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Wake Profile', createdAt: 1, updatedAt: 2 } },
        }) } }] };
        http.mockResolvedValue(Response.json(wakePage));
        const release = observeProfileCatalog(scope);
        try {
            await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)?.catalog.status).toBe('ready'));
            const settingsVersion = getStorage().getState().settingsVersion;
            const old = getProfileCatalogSnapshot(scope)!;
            guardRevision = 4;
            http.mockResolvedValue(Response.json({ ...wakePage, referenceGuardRevision: 4,
                rows: [{ ...wakePage.rows[0], revision: 3 }] }));
            const profileChange = { cursor: 1, kind: 'account' as const, entityId: buildProfilePhysicalKey('p'),
                changedAt: 1, hint: { profiles: true } };
            publishHomeAccountChange(scope.serverId, [profileChange.entityId], {
                profileCatalogAffects: plannedChangesAffectProfileCatalog(planSyncActionsFromChanges([profileChange])),
            });
            expect(getProfileCatalogSnapshot(scope)).toMatchObject({ catalog: { status: 'loading' }, data: old.data });
            await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)?.catalog).toMatchObject({ status: 'ready',
                referenceGuardRevision: 4, records: [{ revision: 3 }] }));
            const unchanged = getProfileCatalogSnapshot(scope);
            const sessionChange = { cursor: 2, kind: 'session' as const, entityId: 'unrelated-session', changedAt: 2, hint: null };
            publishHomeAccountChange(scope.serverId, [sessionChange.entityId], {
                profileCatalogAffects: plannedChangesAffectProfileCatalog(planSyncActionsFromChanges([sessionChange])),
            });
            expect(getProfileCatalogSnapshot(scope)).toBe(unchanged);
            expect(getProfileCatalogSnapshot(scope)?.catalog.status).toBe('ready');
            expect(getStorage().getState().settingsVersion).toBe(settingsVersion);
            expect(getProfileCatalogSnapshot({ serverId: 'unobserved-home', accountId: scope.accountId })).toBeNull();
            await new Promise<void>(resolve => setImmediate(resolve));
            const settledGets = currentnessGets;
            for (let index = 0; index < 1_000; index++) publishHomeAccountChange(scope.serverId, [`session-${index}`], {
                source: 'catch-up-pending', changeKinds: ['session'],
            });
            publishHomeAccountChange(scope.serverId, undefined, { source: 'catch-up-pending', changeKinds: ['session'] });
            publishHomeAccountChange(scope.serverId, undefined, { changeKinds: ['session'] });
            publishHomeAccountChange(scope.serverId, undefined, { source: 'catch-up-pending', changeKinds: ['account'] });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(currentnessGets - settledGets).toBe(0);
            for (const changeKinds of [['account'], undefined, [], ['future-domain'], ['artifact'], ['savedSecretResource']] as const) {
                const beforeWake = currentnessGets;
                publishHomeAccountChange(scope.serverId, undefined, { source: 'socket', changeKinds,
                    ...(changeKinds?.[0] === 'future-domain' ? { profileCatalogAffects: false } : {}) });
                await vi.waitFor(() => expect(currentnessGets).toBeGreaterThan(beforeWake));
                await refreshProfileCatalog(scope);
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(getProfileCatalogSnapshot(scope)?.catalog.status).toBe('ready');
            }
        } finally { release(); }
    });
    it('re-reads a demanded Profile catalog only for Artifact rows that can be Profiles', async () => {
        const release = observeProfileCatalog(scope);
        try {
            await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)?.catalog.status).toBe('ready'));
            await new Promise<void>(resolve => setImmediate(resolve));
            const rowReads = () => http.mock.calls.filter(([url]) => new URL(String(url)).pathname === PROFILE_ROWS_ROUTE_V1).length;
            const before = rowReads();
            const ready = getProfileCatalogSnapshot(scope);
            // A busy Account writes Workflow Runs, Discussions and documents all the time; none is a Profile.
            const unrelated = ['workflow-run.v1', 'document', 'discussion.v1'].map(kind => deriveArtifactStoredKindV1({ kind }));
            for (let index = 0; index < 5; index++) {
                const entityId = `unrelated-${index}`;
                const artifactKinds = [unrelated[index % unrelated.length]!];
                // Feed page: the publisher forwards the planner's decision.
                const planned = planSyncActionsFromChanges([{ cursor: 10 + index, kind: 'artifact', entityId, changedAt: 1, hint: { artifactKinds } }]);
                publishHomeAccountChange(scope.serverId, [entityId], { feedPageConsumed: true, changeKinds: ['artifact'],
                    artifactKinds: plannedArtifactKinds(planned), profileCatalogAffects: plannedChangesAffectProfileCatalog(planned) });
                // Socket wake: the fan-out classifies the producer's kind hints.
                publishHomeAccountChangeWake(scope.serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: [entityId], artifactKinds }, 'socket');
            }
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(rowReads() - before).toBe(0);
            expect(getProfileCatalogSnapshot(scope)).toBe(ready);
            // A shared launch profile, or a row without kind hints, still re-reads.
            publishHomeAccountChangeWake(scope.serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: ['shared-profile'],
                artifactKinds: [deriveArtifactStoredKindV1({ kind: 'launch-profile.v1' })] }, 'socket');
            await vi.waitFor(() => expect(rowReads() - before).toBe(1));
            await refreshProfileCatalog(scope);
            await new Promise<void>(resolve => setImmediate(resolve));
            const afterProfile = rowReads();
            publishHomeAccountChangeWake(scope.serverId, { t: 'account-change', changeKinds: ['artifact'], entityIds: ['legacy-row'] }, 'socket');
            await vi.waitFor(() => expect(rowReads()).toBeGreaterThan(afterProfile));
        } finally { release(); }
    });
    it('classifies the Profile source on a foreign Settings write from the socket copy, without a full Settings GET', async () => {
        await readProfileCatalogProjection(scope);
        const { handleUpdateAccountSocketUpdate } = await import('@/sync/engine/account/syncAccount');
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        // Another device writes Settings; the socket delivers the whole new document at the new head.
        settingsHeadVersion = 9;
        await handleUpdateAccountSocketUpdate({ accountUpdate: { settingsV2: { content: { t: 'plain', v: { analyticsOptOut: true } }, version: 9 } },
            updateCreatedAt: 1, currentProfile: { ...profileDefaults }, encryption: null, credentials: credentialsFor('a'), settingsScope: scope,
            applyProfile: () => {}, applySettings: () => {}, applySettingsForScope: () => {}, log: { log: () => {} } });
        settingsReadCounter.count = 0;
        const projection = await readProfileCatalogProjection(scope);
        expect(projection).toMatchObject({ source: 'destination' });
        expect(settingsReadCounter.count).toBe(0);
    });
    it('refreshes the saved statement time when kept current keys become active again', async () => {
        vi.useFakeTimers({ now: 1000 });
        try {
            const { persistAccountE2eeMaterialCustody } = await import('@/sync/ops/account/accountE2eeMaterialCustody');
            const target = { serverUrl: 'https://profile-home-a.example.test', serverId: scope.serverId };
            const secret = new Uint8Array(32).fill(7);
            const historical = { ...credentialsFor('a'), secret: encodeBase64(secret, 'base64url'), custody: 'historical' as const, encryptionOffAtMs: 2000 };
            await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, historical);
            await expect(persistAccountE2eeMaterialCustody({
                credentials: historical,
                captured: { target },
                custody: 'active',
                persistCredentials: async (next, options) => {
                    const stored = await TokenStorage.setCredentialsForServerUrl(target.serverUrl, {
                        serverId: target.serverId, expectedCredentials: options?.expectedCredentials,
                    }, next);
                    if (!stored) throw new Error('Expected the reactivated credential to be stored');
                    return { kind: 'completed' };
                },
            })).resolves.toBe(true);
            const reactivated = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
            if (!reactivated || !isLegacyAuthCredentials(reactivated)) {
                throw new Error('Expected reactivated legacy credentials');
            }
            expect(reactivated.secret).toBe(historical.secret);
            expect(reactivated.custody).toBeUndefined();
            expect(reactivated.encryptionOffAtMs).toBeGreaterThan(2000);
        } finally {
            vi.useRealTimers();
        }
    });

    it('consumes the replacement Plain observation after conversion keeps historical keys', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('@/sync/engine/account/syncAccount');
        const { captureAccountSettingsRequest } = await import('@/sync/api/account/accountSettingsRequest');
        const { persistAccountE2eeMaterialCustody } = await import('@/sync/ops/account/accountE2eeMaterialCustody');
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const accountId = 'account-settings-conversion';
        const secret = new Uint8Array(32).fill(7);
        const activeCredentials = { ...credentialsFor('settings-conversion'), secret: encodeBase64(secret, 'base64url') };
        let currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
        let currentnessReads = 0;
        let settingsReads = 0;
        const account = await restoreServerAccountForTest({
            accountId,
            serverUrl: 'https://settings-conversion.example.test',
            credentials: activeCredentials,
            configureSocket: configureConnectedServerSocketBoundary,
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: currentness.mode, updatedAt: currentness.updatedAt });
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (path === '/v1/account/encryption/currentness') {
                    currentnessReads++;
                    return Response.json(currentness);
                }
                if (path === '/v2/account/settings') {
                    settingsReads++;
                    return Response.json({ version: 1, content: null });
                }
                return null;
            },
        });
        const conversionScope = { serverId: account.serverId, accountId };
        try {
            const initialBinding = await connectedAccountObservation(activeCredentials);
            expect(await initialBinding.read()).toMatchObject({ mode: 'e2ee' });
            const applySettingsForScope = vi.fn();
            const getLocalSettings = vi.fn(() => ({ analyticsOptOut: false }));
            const log = vi.fn();
            const plain = {
                accountUpdate: { settingsV2: { content: { t: 'plain', v: { analyticsOptOut: true } }, version: 2 } },
                updateCreatedAt: 124,
                currentProfile: { ...profileDefaults },
                settingsScope: conversionScope,
                applyProfile: vi.fn(),
                applySettings: vi.fn(),
                applySettingsForScope,
                getLocalSettings,
                log: { log },
            };
            const beforeRejected = [currentnessReads, settingsReads];
            await handleUpdateAccountSocketUpdate({ ...plain, credentials: account.credentials, encryption: null });
            expect(log).toHaveBeenCalledWith(expect.stringContaining('account_settings_content_invalid'));
            expect(applySettingsForScope).not.toHaveBeenCalled();
            expect(getLocalSettings).not.toHaveBeenCalled();
            expect([currentnessReads, settingsReads]).toEqual(beforeRejected);

            // Model the Home's committed migration, then run the converting
            // device's real custody write and replacement connection.
            const captured = await captureAccountSettingsRequest({ credentials: account.credentials, settingsScope: conversionScope });
            if (!captured) throw new Error('Expected the active Account Settings scope');
            try {
                currentness = createPlainAccountEncryptionCurrentnessFixture({ version: 2, settingsVersion: 2 });
                expect(await persistAccountE2eeMaterialCustody({
                    credentials: account.credentials,
                    custody: 'historical',
                    captured,
                    persistCredentials: async (next, options) => {
                        const stored = await TokenStorage.setCredentialsForServerUrl(account.home.serverUrl, {
                            serverId: account.serverId,
                            expectedCredentials: options?.expectedCredentials,
                        }, next);
                        if (!stored) throw new Error('Expected the converting credential to be stored');
                        return { kind: 'completed' };
                    },
                })).toBe(true);
            } finally { captured.dispose(); }
            await switchConnectionToActiveServer();
            const converted = await TokenStorage.getCredentialsForServerUrl(account.home.serverUrl, { serverId: account.serverId });
            expect(converted).toMatchObject({ ...activeCredentials, custody: 'historical' });
            if (!converted) throw new Error('Expected the converted Account credential');
            await vi.waitFor(() => expect(apiSocket.getAccountEncryptionObservationBinding(converted)).not.toBeNull());
            const replacement = apiSocket.getAccountEncryptionObservationBinding(converted);
            expect(await replacement?.read()).toMatchObject({ mode: 'plain' });

            const beforeAccepted = [currentnessReads, settingsReads];
            await handleUpdateAccountSocketUpdate({ ...plain, credentials: converted, encryption: null });
            expect(applySettingsForScope).toHaveBeenCalledWith(conversionScope, expect.objectContaining({ analyticsOptOut: true }), 2);
            expect(getLocalSettings).toHaveBeenCalledTimes(1);
            expect([currentnessReads, settingsReads]).toEqual(beforeAccepted);
        } finally { await account.dispose(); }
    });

    it('reads no full Settings document for a foreign write delivered over a connected socket', async () => {
        installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        scope = await activateHome('socket-copy');
        const binding = await connectedAccountObservation(credentialsFor('socket-copy'));
        await binding.read();
        try {
            const { handleUpdateAccountSocketUpdate } = await import('@/sync/engine/account/syncAccount');
            const { profileDefaults } = await import('@/sync/domains/profiles/profile');
            await handleUpdateAccountSocketUpdate({ accountUpdate: { settingsV2: { content: { t: 'plain', v: { analyticsOptOut: true } }, version: 9 } },
                updateCreatedAt: 1, currentProfile: { ...profileDefaults }, encryption: null, credentials: binding.credentials, settingsScope: scope,
                applyProfile: () => {}, applySettings: () => {}, applySettingsForScope: () => {}, log: { log: () => {} } });
            settingsReadCounter.count = 0;
            // The head is deliberately unknown here: only the live observation may admit the delivered copy.
            settingsHeadVersion = undefined;
            const before = currentnessGets;
            const projection = await readProfileCatalogProjection(scope, undefined, { migrateSkills: false });
            expect(projection).toMatchObject({ source: 'destination' });
            expect(settingsReadCounter.count).toBe(0);
            expect(currentnessGets - before).toBeLessThanOrEqual(1);
        } finally { installDisconnectedServerSocketBoundary(); }
    });
    it('selects native rows for a fresh Account without manufacturing transfer control', async () => {
        const projection = await readProfileCatalogProjection(scope);
        expect(projection.catalog.status).toBe('ready');
        expect(projection).toMatchObject({ source: 'destination' });
        expect(projection.catalog).toMatchObject({ authority: 'inactive', control: null,
            records: [{ record: { id: 'p' } }] });
        expect(http.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
    });
    it('starts shared Profile discovery while the Account census is still in flight', async () => {
        const census = createDeferred<void>();
        const requests: string[] = [];
        const restore = pushRuntimeFetchOverlay(next => async (url, init) => {
            const target = new URL(String(url));
            if (target.pathname === PROFILE_ROWS_ROUTE_V1) {
                requests.push('rows');
                await census.promise;
            } else if (target.pathname === '/v1/artifacts') {
                requests.push('shared');
            } else if (target.pathname === PROFILE_TRANSFER_ROUTE_V1 || target.pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) {
                requests.push('fence');
            }
            return next(url, init);
        });
        const projection = readProfileCatalogProjection(scope, undefined, { migrateSkills: false });
        try {
            await vi.waitFor(() => expect(requests.slice().sort()).toEqual(['rows', 'shared']), { timeout: 2_000 });
            census.resolve();
            await expect(projection).resolves.toMatchObject({ source: 'destination', catalog: { status: 'ready' } });
            expect(requests.slice().sort()).toEqual(['fence', 'fence', 'rows', 'shared']);
        } finally {
            census.resolve();
            await projection;
            restore();
        }
    });
    it('leaves released Profile sources outside the ordinary row reader', async () => {
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        settingsReadCounter.count = 0;
        sourceRaw = { profiles: [{ id: 'legacy', name: 'Legacy', environmentVariables: [
            { name: 'TOKEN', value: 'fixture-inline', isSecret: true }], defaultEnabled: false, createdAt: 1, updatedAt: 2 }] };
        http.mockResolvedValue(Response.json({ ...page, rows: [] }));
        const upgradeRequests: string[] = [];
        const restore = pushRuntimeFetchOverlay(next => async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) upgradeRequests.push(path);
            return next(url, init);
        });
        try {
            const projection = await readProfileCatalogProjection(scope, undefined, { migrateSkills: false });
            expect(projection).toMatchObject({ source: 'destination', catalog: { status: 'ready', records: [] } });
            expect(projection).not.toHaveProperty('legacyProfiles');
            expect(settingsReadCounter.count).toBe(0);
            expect(upgradeRequests).toEqual([]);
            expect(sourceRaw).toMatchObject({ profiles: [{ id: 'legacy', environmentVariables: [{ name: 'TOKEN', isSecret: true }] }] });
        } finally { restore(); }
    });
    it('refuses an old empty row census when activation and source cleanup overtake the captured baseline read', async () => {
        let activated = false;
        const active: ProfileTransferRowReadResponseV1 = { status: 'present', revision: 1, content: { t: 'plain', v: {
            v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4,
            inventory: [{ kind: 'account_row', id: 'legacy', revision: 0 }],
        } } };
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') { activated = true; return Response.json({ version: 5, content: { t: 'plain', v: {} } }); }
            if (path === '/v1/artifacts') return emptyArtifactListFixture(String(url));
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(activated ? active : { status: 'absent' });
            if (path === '/v1/account/entity-rows/profiles') return Response.json({ ...page, rows: [], transferControl: { status: 'absent' } });
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        await expect(readProfileCatalogProjection(scope)).resolves.toMatchObject({ source: null,
            catalog: { status: 'unavailable', reason: 'reference-conflict' } });
    });
    it('merges a composite newly created Resource proof with fresh current revisions of other bindings', async () => {
        const content = LaunchProfileArtifactV1Schema.parse({ kind: 'launch-profile.v1',
            profile: { v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Published', createdAt: 1, updatedAt: 1 }, secretBindings: {} });
        profileArtifact = { id: 'a', ownerAccountId: scope.accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent(buildLaunchProfileArtifactHeaderV1(content)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 2, bodyVersion: 3,
            seq: 3, createdAt: 1, updatedAt: 2 };
        secretResources = [{ resourceId: 'existing', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Existing', kind: 'token', value: 'fixture' } },
            entry: { ref: 'happier:shared-secret:v1:existing', source: 'shared_resource', relationship: 'owner',
                name: 'Existing', kind: 'token', revision: 5, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }];
        const input = { records: [{ revision: 2, record: { ...page.rows[0].content.v,
            secretBindings: { TOKEN: 'happier:shared-secret:v1:new', OTHER: 'happier:shared-secret:v1:existing' } } }],
            expectedMode: 'plain' as const, savedSecretRevisions: [{ resourceId: 'new', expectedRevision: 1 }] };
        const prepare = () => withProfileAccount(scope, undefined, async context => {
            const { catalog, artifactsById } = await readProfileCatalogProjectionInContext(context);
            if (catalog.status !== 'ready') throw new Error(`fixture_catalog_${catalog.status}`);
            return prepareProfileRecordMutationsInContext(context, { ...input, catalog, artifactsById });
        });
        const mutations = await prepare();
        expect(mutations[0].savedSecretRevisions).toEqual([
            { resourceId: 'new', expectedRevision: 1 }, { resourceId: 'existing', expectedRevision: 5 },
        ]);
        secretResources = [];
        await expect(prepare()).rejects.toMatchObject({ code: 'invalid-reference' });
    });
    it('does not rebase a private Profile Save onto an Artifact revision changed after editor admission', async () => {
        const content = LaunchProfileArtifactV1Schema.parse({ kind: 'launch-profile.v1',
            profile: { v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Published', createdAt: 1, updatedAt: 1 }, secretBindings: {} });
        profileArtifact = { id: 'a', ownerAccountId: scope.accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent(buildLaunchProfileArtifactHeaderV1(content)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 2, bodyVersion: 4,
            seq: 3, createdAt: 1, updatedAt: 2 };
        let mutation: ProfileRowMutationV1 | undefined;
        http.mockImplementation(async (_url, init) => {
            if (init?.method === 'POST') {
                mutation = ProfileRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                return Response.json({ status: 'updated', revision: 3, cursor: 4, referenceGuardRevision: 4 });
            }
            return Response.json(page);
        });
        const input = { record: { ...page.rows[0].content.v, secretBindings: { TOKEN: null } },
            expectedRevision: 2, operation: 'update' as const,
            expectedArtifactRevision: { headerVersion: 2, bodyVersion: 3 } };
        await expect(writeProfileRecord(scope, input)).rejects.toMatchObject({ code: 'reference-conflict' });
        expect(mutation).toBeUndefined();
        await expect(writeProfileRecord(scope, { ...input, expectedArtifactRevision: { headerVersion: 2, bodyVersion: 4 } }))
            .resolves.toMatchObject({ status: 'updated', revision: 3 });
        expect(mutation).toMatchObject({ expectedRevision: 2, artifactRevision: { artifactId: 'a', headerVersion: 2, bodyVersion: 4 },
            content: { t: 'plain', v: { secretBindings: { TOKEN: null } } } });
    });
    it('reads SavedSecret metadata through the already captured Profile Account request', async () => {
        setRuntimeFetch(async (url) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [] });
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        const read = 'readSavedSecretCatalogInContext' in savedSecretCatalogApi
            ? savedSecretCatalogApi.readSavedSecretCatalogInContext : undefined;
        expect(typeof read).toBe('function');
        if (typeof read !== 'function') throw new Error('missing_captured_saved_secret_reader');
        await expect(withProfileAccount(scope, undefined, (context) => read(context)))
            .resolves.toEqual({ ok: true, resources: [] });
    });
    it('refuses shared-secret deletion when the real opened Profile inventory contains the reference', async () => {
        await reconnectIdentifiedHomeA();
        const content = LaunchProfileArtifactV1Schema.parse({ kind: 'launch-profile.v1',
            profile: { v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Published', createdAt: 1, updatedAt: 1 }, secretBindings: {} });
        profileArtifact = { id: 'a', ownerAccountId: scope.accountId, access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent(buildLaunchProfileArtifactHeaderV1(content)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 2, bodyVersion: 3,
            seq: 3, createdAt: 1, updatedAt: 2 };
        http.mockImplementation(async () => Response.json({ ...page, rows: [{ ...page.rows[0], content: { t: 'plain', v: {
            ...page.rows[0].content.v, secretBindings: { TOKEN: 'happier:shared-secret:v1:shared-a' },
        } } }] }));
        expect((await readProfileCatalog(scope)).status).toBe('ready');
        await getSyncSingleton().awaitBootstrapForegroundAcquisition();
        await expect(deleteSavedSecretResource({ scope, resourceId: 'shared-a', expectedRevision: 1,
            expectedSettingsVersion: 4, confirmedByPresentUser: true })).resolves.toMatchObject({ ok: false, reason: 'in_use',
            references: [{ owner: 'profile', path: 'profileRows.p.secretBindings.TOKEN' }] });
    });
    it('refuses shared-secret deletion before dispatch when Profile inventory is incomplete', async () => {
        http.mockImplementation(async () => Response.json({ ...page, complete: false }));
        await expect(deleteSavedSecretResource({ scope, resourceId: 'shared-a', expectedRevision: 1,
            expectedSettingsVersion: 4 })).resolves.toEqual({ ok: false, reason: 'unavailable' });
    });
    it('opens the actual row schema without fabricating Plain Account keys', async () => {
        const catalog = await readProfileCatalog(scope);
        expect(catalog).toMatchObject({ status: 'ready', authority: 'inactive', control: null,
            controlRevision: 'absent', referenceGuardRevision: 3,
            records: [{ revision: 2, record: { id: 'p', enabled: true } }] });
        expect(http.mock.calls.every(([url]) => new URL(String(url)).hostname === 'profile-home-a.example.test')).toBe(true);
    });
    it('does not return a delayed A row after the captured Home lifetime retires', async () => {
        let finish!: (response: Response) => void;
        http.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const pending = readProfileCatalog(scope);
        await vi.waitFor(() => expect(http).toHaveBeenCalled());
        await activateHome('b');
        // Focus changes retain an explicit Home's authority. Retire the
        // captured A request through its real credential-removal boundary.
        await TokenStorage.removeCredentialsForServerUrl('https://profile-home-a.example.test', { serverId: scope.serverId });
        finish(Response.json(page));
        await expect(pending).resolves.toMatchObject({ status: 'unavailable', reason: 'scope-retired' });
    });
});
