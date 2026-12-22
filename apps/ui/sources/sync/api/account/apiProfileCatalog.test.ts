import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import {
    ArtifactHttpReadV1Schema,
    ArtifactReadBatchHttpInputV1Schema,
    ArtifactReadBatchResponseV1Schema,
    ArtifactReadHeadersBatchResponseV1Schema,
} from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@/encryption/base64';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getStorage } from '@/sync/domains/state/storage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { pushRuntimeFetchOverlay, resetRuntimeFetch, setRuntimeFetch, type RuntimeFetch } from '@/utils/system/runtimeFetch';
import { readProfileCatalog, readProfileCatalogInContext, readProfileCatalogProjection, readProfileCatalogProjectionInContext, withProfileAccount, prepareProfileRecordMutationsInContext, writeProfileRecord } from './apiProfileCatalog';
import { buildLaunchProfileArtifactHeaderV1, LaunchProfileArtifactV1Schema } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readStoredRoleBodyV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import * as savedSecretCatalogApi from './apiSavedSecretCatalog';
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
import { deleteSavedSecretResource, promotePersonalSavedSecretResource } from '@/sync/ops/settings/savedSecretResourceOperations';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { getSavedSecretCatalogSnapshot, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { SharedSavedSecretPromoteInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { AccountSettingsPersistedObjectSchema } from '@happier-dev/protocol/account/settings/accountSettingsPersistedObject';
import { deriveSettingsSecretsKeySetV1, encryptSecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { createDeferred, renderHook } from '@/dev/testkit';
import { useAiLaunchProfilesWithReadState } from '@/sync/store/useAiLaunchProfiles';
import { useSessionAuthoringControlFacts } from '@/components/sessions/authoring/controls/useSessionAuthoringControlFacts';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { refreshProfileCatalog, invalidateProfileCatalogProjection } from '@/sync/engine/settings/profileCatalogEngine';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { readUiProfileCatalogSnapshot } from '@/sync/domains/profiles/aiLaunchProfileCollection';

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
    it('reads the addressed active Profile through selection without opening the whole catalog', async () => {
        const { readSelectedProfileCatalogProfileInContext } = await import('./apiProfileCatalog');
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'p', name: 'Selected Profile', createdAt: 1, updatedAt: 1 });
        const saved = ProfileRecordV1Schema.parse({ ...page.rows[0].content.v, definition: { kind: 'inline', profile } });
        const content = { t: 'plain', v: saved };
        transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: {
            v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [],
        } } };
        http.mockImplementation(async (url, init) => {
            if (new URL(String(url)).pathname === PROFILE_RECORD_READ_ROUTE_V1) {
                expect(init?.method).toBe('POST');
                expect(JSON.parse(String(init?.body))).toEqual({ id: profile.id, includeTransferControl: true });
                return Response.json({ row: { status: 'present', revision: 2, content }, transferControl });
            }
            return Response.json({ ...page, transferControl, rows: [{ id: saved.id, revision: 2, content }] });
        });
        expect(await withProfileAccount(scope, undefined, context => readSelectedProfileCatalogProfileInContext(context, profile.id)))
            .toMatchObject({ id: profile.id, name: profile.name, profileRecordRevision: 2 });
        expect(profileRequests).toEqual([PROFILE_RECORD_READ_ROUTE_V1]);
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
        getStorage().setState(state => ({ settingsScope: unavailableScope, settings: { ...state.settings, useProfiles: true } }));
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
    it('publishes active destination Profiles before history cleanup without borrowing retired maintenance', async () => {
        const history = createDeferred<Response>();
        const replacementHistory = createDeferred<Response>();
        let historyPending = false;
        let historyReads = 0;
        let revision = 2;
        const active: ProfileTransferRowReadResponseV1 = { status: 'present', revision: 1, content: { t: 'plain', v: {
            v: 1, phase: 'active', sourceSettingsVersion: 4, migratedLogicalRevision: 4, inventory: [],
        } } };
        const profile = AIBackendProfileSchema.parse({ id: 'p', name: 'Current Profile', createdAt: 1, updatedAt: 2 });
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 4 }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ version: 4, content: { t: 'plain', v: {} } });
            if (path === '/v1/artifacts') return emptyArtifactListFixture(String(url));
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(active);
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ ...page, transferControl: active,
                rows: [{ id: 'p', revision, content: { t: 'plain', v: { ...page.rows[0].content.v,
                    definition: { kind: 'legacy', profile: { ...profile, name: `Revision ${revision}` } } } } }] });
            if (path === '/v2/account/settings/history') {
                historyPending = true;
                historyReads += 1;
                if (historyReads === 1) return history.promise;
                if (historyReads === 2) return replacementHistory.promise;
                return Response.json({ snapshots: [] });
            }
            return new Response(null, { status: 404 });
        });
        const pending = refreshProfileCatalog(scope);
        try {
            await vi.waitFor(() => expect(historyPending).toBe(true));
            expect(getProfileCatalogSnapshot(scope)).toMatchObject({ stale: false, source: 'destination',
                catalog: { status: 'ready', records: [{ revision: 2, record: { definition: { profile: { name: 'Revision 2' } } } }] } });
            revision = 3;
            const refreshed = invalidateProfileCatalogProjection(scope);
            expect(getProfileCatalogSnapshot(scope)?.stale).toBe(true);
            await refreshed;
            expect(getProfileCatalogSnapshot(scope)).toMatchObject({ stale: false,
                catalog: { status: 'ready', records: [{ revision: 3 }] } });
            expect(historyReads).toBe(1);
            // Retire the captured Account through credential removal before
            // reactivation; reconnecting with unchanged credentials retains it.
            // The replacement must not borrow the retired request's maintenance.
            await TokenStorage.removeCredentialsForServerUrl('https://profile-home-a.example.test', { serverId: scope.serverId });
            scope = await activateHome('a');
            revision = 4;
            await refreshProfileCatalog(scope);
            await vi.waitFor(() => expect(historyReads).toBe(2));
            expect(getProfileCatalogSnapshot(scope)).toMatchObject({ stale: false,
                catalog: { status: 'ready', records: [{ revision: 4 }] } });
            history.resolve(Response.json({ snapshots: [] }));
            replacementHistory.resolve(Response.json({ snapshots: [] }));
            await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)).toMatchObject({ stale: false,
                cleanup: { status: 'complete' }, catalog: { status: 'ready', records: [{ revision: 4 }] } }));
        } finally {
            history.resolve(Response.json({ snapshots: [] }));
            replacementHistory.resolve(Response.json({ snapshots: [] }));
            await pending;
        }
    });
    it('keeps already-valid shared material available when an uncharacterized legacy material source remains pending', async () => {
        sourceRaw = { secrets: [{ id: 'future-material', name: 'Future', kind: 'token', createdAt: 1, updatedAt: 1,
            encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'future-secret-envelope', c: 'opaque' } } }] };
        const source = sourceRaw;
        http.mockImplementation(async () => Response.json({ ...page, rows: [] }));
        secretResources = [{ resourceId: 'already-ready', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Current', kind: 'token', value: 'current-private' } },
            entry: { ref: 'happier:shared-secret:v1:already-ready', source: 'shared_resource', relationship: 'owner',
                name: 'Current', kind: 'token', revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }];
        await refreshSavedSecretCatalog(scope);
        expect(getSavedSecretCatalogSnapshot(scope)).toMatchObject({ status: 'ready',
            materializedSecrets: [{ id: 'happier:shared-secret:v1:already-ready', encryptedValue: { value: 'current-private' } }] });
        // The material-demand owner publishes foreground resources before its
        // retained legacy import settles; observe that maintenance separately.
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(scope)?.legacyImport)
            .toMatchObject({ status: 'pending', reason: 'source-uncharacterized' }));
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
    it('retains an unknown promotion outcome when only the deterministic resource is visible and the source rewrite is not proven', async () => {
        const secret = { id: 'legacy-token', name: 'Legacy token', kind: 'token' as const,
            encryptedValue: { _isSecretValue: true as const, value: 'fixture-private' }, createdAt: 1, updatedAt: 2 };
        sourceRaw = { secrets: [secret], secretBindingsByProfileId: { p: { TOKEN: secret.id } },
            actionsSettingsV1: promotionActionsSettings };
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'personal-saved-secret', secretId: secret.id } });
        let dispatched = false;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 4 }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/account/settings') return Response.json({ version: 4, content: { t: 'plain', v: sourceRaw } });
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ ...page, rows: [] });
            if (path === '/v1/artifacts') return emptyArtifactListFixture(String(url));
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: dispatched ? [{
                resourceId, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: secret.name, kind: secret.kind, value: 'fixture-private' } },
                entry: { ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship: 'owner',
                    name: secret.name, kind: secret.kind, revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            }] : [] });
            if (path === '/v1/account/saved-secrets/resources/promote' && init?.method === 'POST') {
                dispatched = true;
                throw new Error('fixture_response_lost');
            }
            const referenceCatalog = readAbsentReferenceCatalogFixture(path, init);
            if (referenceCatalog) return referenceCatalog;
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        getStorage().getState().applySettingsForScope(scope, {
            ...getStorage().getState().settings, actionsSettingsV1: promotionActionsSettings,
        }, 4);
        await expect(promotePersonalSavedSecretResource({ scope, expectedSettingsVersion: 4, secret,
            accountGrants: [], teamGrants: [], groupGrants: [] })).resolves.toEqual({ ok: false, reason: 'outcome_unknown' });
        expect(dispatched).toBe(true);
        expect(sourceRaw.secrets).toEqual([secret]);
        expect(sourceRaw.secretBindingsByProfileId).toEqual({ p: { TOKEN: secret.id } });
    });
    it.each(['plain', 'e2ee'] as const)('imports a legacy SavedSecret at the actual material demand owner in %s without replaying an already committed source', async mode => {
        const material = mode === 'e2ee' ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(4) } : null;
        const secret = { id: 'legacy-token', name: 'Legacy token', kind: 'token',
            encryptedValue: material ? { _isSecretValue: true,
                encryptedValue: encryptSecretStringV1('fixture-private', deriveSettingsSecretsKeySetV1(material).writeKey,
                    length => new Uint8Array(length).fill(12)) }
                : { _isSecretValue: true, value: 'fixture-private' }, createdAt: 1, updatedAt: 2 };
        sourceRaw = { secrets: [secret], secretBindingsByProfileId: { 'builtin-default': { TOKEN: secret.id } },
            futureSibling: { preserve: true }, actionsSettingsV1: promotionActionsSettings };
        let version = 4;
        const contentKeyFingerprint = material ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) : null;
        const rawEnvelope = () => !material ? { t: 'plain', v: sourceRaw } : { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: sourceRaw,
                randomBytes: length => new Uint8Array(length).fill(11) }) };
        const committed: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption/currentness') return Response.json({
                ...createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: version }), mode, contentKeyFingerprint,
                recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' },
            });
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/account/settings') return Response.json({ version, content: rawEnvelope() });
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ ...page, rows: [] });
            if (path === '/v1/artifacts') return emptyArtifactListFixture(String(url));
            if (path === '/v1/account/saved-secrets/resources') return readSecretMetadataFixture();
            if (path === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: secretResources });
            if (path === '/v1/account/saved-secrets/resources/promote' && init?.method === 'POST') {
                const mutation = SharedSavedSecretPromoteInputV1Schema.parse(JSON.parse(String(init.body)));
                expect(mutation.expectedSettingsVersion).toBe(version);
                expect(mutation.referenceCensus).toMatchObject({ accountMode: mode, profileTransferRevision: 'absent',
                    profiles: { referenceGuardRevision: 3, rows: [] }, remoteHosts: { revision: 'absent', resourceRefs: [] },
                    catalogs: { mcp: 'absent', acp: 'absent', providerConnections: 'absent',
                        connectedConfigurations: 'absent', connectedPurposes: 'absent' } });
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
            const referenceCatalog = readAbsentReferenceCatalogFixture(path, init);
            if (referenceCatalog) return referenceCatalog;
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        if (material) {
            await disconnectActiveServerConnection();
            const credentials: AuthCredentials = { ...credentialsFor('a'), secret: Buffer.from(material.secret).toString('base64url') };
            await TokenStorage.setCredentialsForServerUrl('https://profile-home-a.example.test', { serverId: scope.serverId }, credentials);
            await restoreConnectionToActiveServer(credentials);
            getStorage().setState({ profileScope: scope, settingsScope: scope });
        }
        getStorage().getState().applySettingsForScope(scope, {
            ...getStorage().getState().settings, actionsSettingsV1: promotionActionsSettings,
        }, 4);
        await refreshSavedSecretCatalog(scope);
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: scope.accountId,
            source: { kind: 'personal-saved-secret', secretId: secret.id } });
        const resourceRef = `happier:shared-secret:v1:${resourceId}`;
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(scope)).toMatchObject({ status: 'ready',
            legacyImport: { status: 'complete' },
            materializedSecrets: [{ id: resourceRef, encryptedValue: { value: 'fixture-private' } }] }));
        expect(committed).toHaveLength(1);
        expect(sourceRaw).toMatchObject({ secrets: [], secretBindingsByProfileId: { 'builtin-default': { TOKEN: resourceRef } },
            futureSibling: { preserve: true } });
        expect(getSavedSecretCatalogSnapshot(scope)).toMatchObject({ status: 'ready',
            materializedSecrets: [{ id: resourceRef, encryptedValue: { value: 'fixture-private' } }] });
        await refreshSavedSecretCatalog(scope);
        expect(committed).toHaveLength(1);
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
            const initialBinding = apiSocket.getAccountEncryptionObservationBinding(activeCredentials);
            expect(await initialBinding?.read()).toMatchObject({ mode: 'e2ee' });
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
            await handleUpdateAccountSocketUpdate({ ...plain, credentials: activeCredentials, encryption: null });
            expect(log).toHaveBeenCalledWith(expect.stringContaining('account_settings_content_invalid'));
            expect(applySettingsForScope).not.toHaveBeenCalled();
            expect(getLocalSettings).not.toHaveBeenCalled();
            expect([currentnessReads, settingsReads]).toEqual(beforeRejected);

            // Model the Home's committed migration, then run the converting
            // device's real custody write and replacement connection.
            const captured = await captureAccountSettingsRequest({ credentials: activeCredentials, settingsScope: conversionScope });
            if (!captured) throw new Error('Expected the active Account Settings scope');
            try {
                currentness = createPlainAccountEncryptionCurrentnessFixture({ version: 2, settingsVersion: 2 });
                expect(await persistAccountE2eeMaterialCustody({
                    credentials: activeCredentials,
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
    it('projects genuine inactive predecessor rows for repair without dropping inline credentials', async () => {
        sourceRaw = { profiles: [{ id: 'legacy', name: 'Legacy', environmentVariables: [
            { name: 'TOKEN', value: 'fixture-inline', isSecret: true }], defaultEnabled: false, createdAt: 1, updatedAt: 2 }] };
        http.mockResolvedValue(Response.json({ ...page, rows: [] }));
        const projection = await readProfileCatalogProjection(scope);
        expect(projection.catalog.status).toBe('ready');
        expect(projection).toMatchObject({ source: 'legacy', legacyProfiles: [{ id: 'legacy', enabled: false,
            environmentVariables: [{ name: 'TOKEN', value: 'fixture-inline', isSecret: true }] }] });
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
    it.each(['explicit read', 'initial destination'] as const)(
        'activates a genuine eligible predecessor through the captured transfer carrier (%s)',
        async (consumer) => {
        sourceRaw = { futureSibling: { keep: true }, profiles: [{ id: 'legacy', name: 'Legacy', environmentVariables: [],
            defaultEnabled: false, createdAt: 1, updatedAt: 2 }] };
        let transfer: ProfileTransferRowReadResponseV1 = { status: 'absent' };
        let rows: ProfileRowV1[] = [];
        const posted: string[] = [];
        let allowCleanup = false;
        let sourceVersion = 4;
        let historyRead = false;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), settingsVersion: sourceVersion });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                if (init?.method === 'POST' && allowCleanup) {
                    const mutation = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                    expect(mutation.expectedProfileTransferRevision).toBe(transfer.status === 'present' ? transfer.revision : 'absent');
                    expect(mutation.expectedVersion).toBe(sourceVersion);
                    if (mutation.content?.t !== 'plain') throw new Error('fixture_requires_plain');
                    sourceRaw = mutation.content.v;
                    return Response.json({ success: true, version: ++sourceVersion });
                }
                return Response.json({ version: sourceVersion, content: { t: 'plain', v: sourceRaw } });
            }
            if (path === '/v2/account/settings/history') { historyRead = true; return Response.json({ snapshots: [] }); }
            if (path === '/v1/artifacts') return emptyArtifactListFixture(String(url));
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 3 });
            if (path === PROFILE_TRANSFER_ROUTE_V1) {
                if (init?.method !== 'POST') return Response.json(transfer);
                const mutation = ProfileTransferMutationV1Schema.parse(JSON.parse(String(init.body)));
                posted.push(mutation.operation);
                if (mutation.operation === 'prepare') rows = mutation.imports.map(row => ({ id: row.id, revision: 0, content: row.content }));
                const revision = transfer.status === 'present' ? transfer.revision + 1 : 0;
                transfer = { status: 'present', revision, content: mutation.content };
                return Response.json({ status: 'updated', revision, cursor: revision });
            }
            if (path === '/v1/account/entity-rows/profiles') return Response.json({ ...page, rows, transferControl: transfer });
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        let projection: Awaited<ReturnType<typeof readProfileCatalogProjection>>;
        if (consumer === 'initial destination') {
            vi.stubGlobal('document', { documentElement: { classList: { contains: () => true, remove: () => {} } } });
            const { finishLaunchCurtain } = await import('@/boot/launchCurtain');
            const foreground = createDeferred<Awaited<ReturnType<typeof readProfileCatalogProjection>>>();
            const read = readProfileCatalogProjection(scope, undefined, {
                migrateSkills: false, onReady: ready => foreground.resolve(ready),
            });
            try {
                const ready = await Promise.race([foreground.promise, read]);
                expect(posted).toEqual([]);
                expect(ready).toMatchObject({ source: 'legacy', legacyProfiles: [{ id: 'legacy' }] });
            } finally {
                finishLaunchCurtain();
                vi.unstubAllGlobals();
                projection = await read;
            }
        } else {
            projection = await readProfileCatalogProjection(scope, undefined, { migrateSkills: false });
        }
        expect(projection).toMatchObject({ source: 'destination', catalog: { status: 'ready', source: 'destination',
            authority: 'active', records: [{ record: { id: 'legacy', enabled: false } }] } });
        expect(posted).toEqual(['prepare', 'activate']);
        expect(projection).toMatchObject({ cleanup: { status: 'cleanup-pending' } });
        allowCleanup = true;
        const resumed = await readProfileCatalogProjection(scope, undefined, { migrateSkills: false });
        expect(resumed).toMatchObject({ source: 'destination', cleanup: { status: 'complete' } });
        expect(sourceRaw).toEqual({ futureSibling: { keep: true } });
        expect(historyRead).toBe(true);
        expect(posted).toEqual(['prepare', 'activate']);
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
        await expect(getSyncSingleton().mutateAccountSettingsOnce({ expectedSettingsScope: scope, expectedSettingsVersion: 4,
            mutate: raw => ({ settings: { ...raw }, value: undefined }) })).resolves.toMatchObject({ status: 'applied' });
        await expect(deleteSavedSecretResource({ scope, resourceId: 'shared-a', expectedRevision: 1,
            expectedSettingsVersion: 4 })).resolves.toMatchObject({ ok: false, reason: 'in_use',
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
