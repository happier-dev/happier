import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { act } from 'react-test-renderer';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, ACP_CATALOG_ACCOUNT_ROW_KEY_V1, ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1, AcpCatalogRowMutationV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { applyAcpCatalogSnapshot, getAcpCatalogSnapshot, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { encodeScmDiffSummaryModelOverride } from '@/settings/scmDiffSummary/settings';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { AccountSettingsV2HistoryMutationRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { SharedSavedSecretPromoteInputV1Schema, SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { KIRO_ACP_STDERR_RULES } from '@happier-dev/plugins-kiro/agent/acp/transport';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import sodium from '@/encryption/libsodium.lib';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

installDisconnectedServerSocketBoundary();
const { getStorage } = await import('@/sync/domains/state/storage');
const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { resolveServerProfileScopeId, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
const { createDeferred, renderHook, standardCleanup } = await import('@/dev/testkit');
const { readAcpCatalog, writeAcpCatalogRecord, updateAcpCatalogInContext } = await import('./apiAcpCatalog');
const { refreshAcpCatalog, observeAcpCatalog, resetAcpCatalogEngineForTests } = await import('@/sync/engine/settings/acpCatalogEngine');
const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
const { resolveVoiceConfiguredAgentTarget } = await import('@/voice/agent/resolveVoiceConfiguredAgentTarget');
const { canAgentResume } = await import('@/agents/runtime/resumeCapabilities');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createVoiceAgentSettingsCatalogReader } = await import('@/sync/ops/actions/voiceAgentSettingsCatalog');
const { createScmDiffSummarySettingsCatalogReader } = await import('@/sync/ops/actions/scmDiffSummarySettingsCatalog');
const { useResumeCapabilityOptions } = await import('@/agents/hooks/useResumeCapabilityOptions');
const { useAcpCatalog, useAcpCatalogForServer } = await import('@/sync/store/useAcpCatalog');
const { resetAccountSettingsRawSnapshotsForTests, retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
beforeAll(loadSyncSingletonForTests);
let scope: { serverId: string; accountId: string };
let raw: Record<string, unknown>;
const definition = AcpBackendDefinitionV1Schema.parse({ id: 'row-review', name: 'row-review', title: 'Row review', launch: { kind: 'command' as const, command: 'review', args: [] },
    createdAt: 1, updatedAt: 1 });
let row: unknown;
let catalogReads = 0;
/** The identity the default Home advertises; a Home that promotes saved secrets needs one. */
let homeIdentityId: string | null = null;
let pendingCatalogResponse: Promise<Response> | null = null;
const promotionActionsSettings = normalizeActionsSettingsV1({ v: 1, actions: {},
    approvalWaivedSurfaces: { 'secrets.shared.promote': ['ui'] } });
// The fake backend resets every test; its credentials identify a new fixture lifetime as well.
let credentialFixtureRevision = 0;
const credentialsFor = (name: string): AuthCredentials => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: `account-${name}`,
    jti: `acp-fixture-${credentialFixtureRevision}` })).toString('base64url')}.signature` });
const testHomes = new Map<string, string>();
async function activateHome(name: string, serverIdentityId?: string) {
    homeIdentityId = serverIdentityId ?? null;
    await disconnectActiveServerConnection();
    let profile = await upsertAndActivateServer({ serverUrl: `https://acp-home-${name}.example.test`, name });
    if (serverIdentityId) {
        const identified = await setServerProfileIdentityForUrl(profile.serverUrl, serverIdentityId);
        if (!identified) throw new Error('Test Home identity could not be established');
        profile = identified;
    }
    const serverId = resolveServerProfileScopeId(profile);
    testHomes.set(profile.serverUrl, serverId);
    const credentials = credentialsFor(name);
    await TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId }, credentials);
    await restoreConnectionToActiveServer(credentials);
    const next = { serverId, accountId: `account-${name}` };
    getStorage().setState({ profileScope: next, settingsScope: next });
    return next;
}
beforeEach(async () => {
    credentialFixtureRevision += 1;
    catalogReads = 0;
    pendingCatalogResponse = null;
    raw = {};
    row = { status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, definitions: [definition] } } };
    setRuntimeFetch(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeIdentityId } } }));
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v2/account/settings') return Response.json({ version: 4, content: { t: 'plain', v: raw } });
        if (path === '/v1/artifacts') return Response.json([]);
        if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
            catalogReads += 1;
            return pendingCatalogResponse ?? Response.json(row);
        }
        return new Response(null, { status: 404 });
    });
    scope = await activateHome('a');
    // Tests replace the served Settings document without moving its version; start each without an admitted copy.
    resetAccountSettingsRawSnapshotsForTests();
});
afterEach(async () => {
    await standardCleanup();
    resetAcpCatalogEngineForTests(); resetAcpCatalogSnapshotsForTests();
    // Each test serves its own Settings document at a reused version; the admitted document is per fixture lifetime.
    resetAccountSettingsRawSnapshotsForTests();
    await disconnectActiveServerConnection();
    // Account-owned maintenance outlives the focused view; retire the fixture credentials too.
    for (const [serverUrl, serverId] of testHomes) await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
    testHomes.clear();
    retireActiveServerAccountScopeLifetime(); resetRuntimeFetch();
});
describe('ACP captured Account row snapshots', () => {
    it('settles an unknown Home without borrowing the active Account catalog', async () => {
        const hook = await renderHook(() => useAcpCatalogForServer('unknown-resume-home'));
        await vi.waitFor(() => expect(hook.getCurrent().catalog).toEqual({ status: 'unavailable', reason: 'unknown_home' }));
        expect(hook.getCurrent().snapshot).toBeNull();
    });

    it.each([null, undefined])('observes the active Home when the route Home is %s', async serverId => {
        const hook = await renderHook(() => useAcpCatalogForServer(serverId));
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.catalog).toMatchObject({ status: 'ready', revision: 3 }));
        expect(hook.getCurrent().snapshot?.scope).toEqual(scope);
    });

    it('observes a routed Home using its own credential-bound Account', async () => {
        const routedScope = scope;
        await activateHome('b');
        const hook = await renderHook(() => useAcpCatalogForServer(routedScope.serverId));
        await vi.waitFor(() => expect(hook.getCurrent().snapshot?.catalog).toMatchObject({ status: 'ready', revision: 3 }));
        expect(hook.getCurrent().snapshot?.scope).toEqual(routedScope);
    });

    it.each([false, true])('retains a cold stale catalog only while its captured Account is admitted (retired: %s)', async retired => {
        const first = createDeferred<Response>();
        const trailing = createDeferred<Response>();
        pendingCatalogResponse = first.promise;
        const hook = await renderHook(() => useAcpCatalog(scope));
        try {
            await vi.waitFor(() => expect(catalogReads).toBe(1));
            pendingCatalogResponse = trailing.promise;
            await act(async () => { publishHomeAccountChange(scope.serverId, [ACP_CATALOG_ACCOUNT_ROW_KEY_V1]); });
            if (retired) {
                // Request Account custody follows credentials, independently of the UI's active lifetime.
                await act(async () => { await TokenStorage.setCredentialsForServerUrl('https://acp-home-a.example.test',
                    { serverId: scope.serverId }, credentialsFor('replacement')); });
                const settled = refreshAcpCatalog(scope);
                await act(async () => {
                    first.resolve(Response.json(row));
                    trailing.resolve(Response.json(row));
                    await settled;
                });
                expect(hook.getCurrent().snapshot?.data).toBeNull();
                await expect(hook.getCurrent().write({ v: 1, definitions: [definition] })).rejects.toMatchObject({ code: 'catalog-unavailable' });
                return;
            }
            await act(async () => { first.resolve(Response.json(row)); });
            await vi.waitFor(() => expect(catalogReads).toBe(2));
            await vi.waitFor(() => expect(hook.getCurrent().snapshot?.data?.definitions).toEqual([definition]));
            expect(hook.getCurrent().snapshot).toMatchObject({ stale: true, catalog: { status: 'loading' }, revision: 3 });
            await expect(hook.getCurrent().write({ v: 1, definitions: [definition] })).rejects.toMatchObject({ code: 'catalog-unavailable' });
            await act(async () => { trailing.resolve(Response.json(row)); });
            await vi.waitFor(() => expect(hook.getCurrent().snapshot).toMatchObject({ stale: false, catalog: { status: 'ready' } }));
            expect(catalogReads).toBe(2);
        } finally {
            first.resolve(Response.json(row));
            trailing.resolve(Response.json(row));
            await hook.unmount();
        }
    });

    it.each(['picker', 'retained-page'] as const)('defers a closed picker catalog and revalidates retained rows once on reopen (%s)', async mode => {
        let active = false;
        let renders = 0;
        const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(
            PluginSurfaceFocusEligibilityProvider, { active: mode === 'picker' || active, children },
        );
        const hook = await renderHook(({ enabled }: { enabled: boolean }) => {
            renders += 1;
            return useAcpCatalog(scope, { enabled: mode === 'retained-page' || enabled });
        }, {
            initialProps: { enabled: false }, wrapper,
        });
        expect(catalogReads).toBe(0);
        active = true;
        await hook.rerender({ enabled: true });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toMatchObject({ stale: false, data: { definitions: [definition] } }));
        expect(catalogReads).toBe(1);
        const cachedData = hook.getCurrent().snapshot?.data;
        active = false;
        await hook.rerender({ enabled: false });
        await act(async () => publishHomeAccountChange(scope.serverId));
        expect(catalogReads).toBe(1);
        renders = 0;
        await act(async () => applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 4,
            record: { v: 1, definitions: [definition] } }, true));
        row = { status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, definitions: [definition] } } };
        expect(renders).toBe(0);
        const pending = createDeferred<Response>();
        pendingCatalogResponse = pending.promise;
        try {
            active = true;
            await hook.rerender({ enabled: true });
            await vi.waitFor(() => expect(catalogReads).toBe(2));
            expect(hook.getCurrent().snapshot).toMatchObject({ stale: true, catalog: { status: 'loading' } });
            expect(hook.getCurrent().snapshot?.data).toBe(cachedData);
            await act(async () => pending.resolve(Response.json(row)));
            await vi.waitFor(() => expect(hook.getCurrent().snapshot?.stale).toBe(false));
            expect(catalogReads).toBe(2);
        } finally {
            pending.resolve(Response.json(row));
        }
    });
    it.each([
        { status: 500, body: { error: 'internal' }, code: 'outcome_unknown' },
        { status: 503, body: { error: 'database_transaction_conflict_exhausted', statusCode: 503 }, code: 'database_transaction_conflict_exhausted' },
    ])('preserves the ACP HTTP mutation disposition ($status / $code)', async ({ status, body, code }) => {
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) return init?.method === 'POST'
                ? Response.json(body, { status }) : Response.json(row);
            return new Response(null, { status: 404 });
        });
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [definition] }, expectedRevision: 3 }))
            .rejects.toMatchObject({ code });
    });
    it('loads and edits every custom agent a 0.2 app saved, including Kiro, beside an entry with a profile no version saves', async () => {
        // The exact entries 0.2's AcpBackendEditorScreen saves; it set `kiro` on its own for any `kiro-cli` command.
        // The third is not one 0.2 could save: it stands for a profile this version does not know, which must not hide the others.
        const saved = (id: string, command: string, transportProfile: string) => ({ id, name: id, title: id, command, args: ['acp'], env: {},
            auth: { support: 'unsupported' }, transportProfile, capabilities: { supportsLoadSession: false, supportsModes: 'unknown',
                supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' }, createdAt: 1, updatedAt: 1 });
        raw = { acpCatalogSettingsV1: { v: 2, backends: [saved('my-kiro', 'kiro-cli', 'kiro'), saved('my-agent', 'my-agent-cli', 'generic'),
            saved('later-agent', 'later-cli', 'later-profile')] } };
        row = { status: 'absent' };
        let revision = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ version: 4, content: { t: 'plain', v: raw } });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method !== 'POST') return Response.json(row);
                row = { status: 'present', revision: ++revision, content: AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body))).content };
                return Response.json({ status: 'updated', revision, cursor: revision });
            }
            return new Response(null, { status: 404 });
        });
        const { catalog } = await readAcpCatalog(scope);
        expect(catalog).toMatchObject({ status: 'ready', source: 'predecessor', record: { definitions: [
            { id: 'my-kiro', launch: { kind: 'command', command: 'kiro-cli', args: ['acp'] }, runtime: { stderrRules: KIRO_ACP_STDERR_RULES } },
            { id: 'my-agent' }, { id: 'later-agent' }] } });
        if (catalog.status !== 'ready') return;
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: catalog.record.definitions.map(entry => ({ ...entry, title: `${entry.title} edited` })) },
            expectedRevision: 'absent', sourceSettingsVersion: 4 })).resolves.toMatchObject({ status: 'updated', revision: 2 });
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'ready', revision: 2, record: { definitions: [
            { title: 'my-kiro edited' }, { title: 'my-agent edited' }, { title: 'later-agent edited' }] } } });
    });
    it('projects an absent row from the Settings document Sync already admitted instead of reading it again', async () => {
        row = { status: 'absent' };
        let settingsReads = 0;
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 4 }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') { settingsReads += 1; return Response.json({ version: 4, content: { t: 'plain', v: raw } }); }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(row);
            return new Response(null, { status: 404 });
        });
        retainAccountSettingsRawSnapshot(scope, 4, null);
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'ready', revision: 'absent' }, source: { raw: {}, version: 4 } });
        expect(settingsReads).toBe(0);
    });
    it('retains the admitted row revision when malformed sibling definitions make the inventory partial', async () => {
        row = { status: 'present', revision: 10, content: { t: 'plain', v: { v: 1,
            definitions: [definition, { id: 'malformed-sibling' }] } } };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'partial', revision: 10,
            record: { definitions: [definition] } } });
    });
    it('retains unreadable present row revision without granting catalog authority', async () => {
        row = { status: 'present', revision: 10, content: { t: 'plain', v: { v: 99, definitions: [] } } };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: {
            status: 'unavailable', reason: 'invalid-stored-content', revision: 10,
        } });
    });
    it('renews a retired cold catalog read when the same Account is restored while another observer survives', async () => {
        const pending = createDeferred<Response>();
        let reads = 0;
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                reads += 1;
                return reads === 1 ? pending.promise : Response.json(row);
            }
            if (path === '/v1/artifacts') return Response.json([]);
            return new Response(null, { status: 404 });
        });
        // A second mounted consumer keeps the canonical loader observed during restoration.
        const release = observeAcpCatalog(scope);
        try {
            const hook = await renderHook(() => useAcpCatalog(scope));
            await vi.waitFor(() => expect(reads).toBe(1));
            // Sync reset retires the Account even when its scope keys and credentials do not change.
            await act(async () => {
                retireActiveServerAccountScopeLifetime();
            });
            await act(async () => pending.resolve(Response.json({ status: 'present', revision: 2,
                content: { t: 'plain', v: { v: 1, definitions: [] } } })));
            await vi.waitFor(() => expect(hook.getCurrent().snapshot).toMatchObject({ stale: false,
                catalog: { status: 'ready', revision: 3, record: { definitions: [definition] } } }));
        } finally {
            pending.resolve(Response.json(row));
            release();
        }
    });
    it.each(['empty', 'personal-source', 'e2ee-unrelated-settings', 'data-key-unrelated-settings'] as const)('publishes the actual mounted catalog outcome for an absent row without activating source data (%s)', async (source) => {
        row = { status: 'absent' };
        raw = source === 'empty' ? {} : source === 'personal-source' ? {
            acpCatalogSettingsV1: { v: 2, backends: [{ ...definition, id: 'kiro', name: 'kiro',
                command: 'kiro-cli', args: ['acp'], transportProfile: 'kiro',
                env: { TOKEN: { t: 'savedSecret', secretId: 'old-token' } } }] },
            secrets: [{ id: 'old-token', name: 'Existing token', kind: 'token',
                encryptedValue: { _isSecretValue: true, value: 'old-token' }, createdAt: 1, updatedAt: 1 }],
        } : { profiles: [], secrets: [], themePreference: 'dark', neighboringUnknown: { preserve: true } };
        const retained = raw;
        const dataKey = source === 'data-key-unrelated-settings';
        const encrypted = source === 'e2ee-unrelated-settings' || dataKey;
        const contentKeyPair = sodium.crypto_box_seed_keypair(new Uint8Array(32).fill(17));
        const material = dataKey
            ? { type: 'dataKey' as const, machineKey: contentKeyPair.privateKey }
            : { type: 'legacy' as const, secret: new Uint8Array(32).fill(4) };
        const settingsVersion = dataKey ? 402 : 4;
        const fingerprint = encrypted ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material,
                ...(dataKey ? { dataKeyPublicKey: contentKeyPair.publicKey } : {}),
            }).contentPublicKeyFingerprint) : null;
        // Both canonical credential modes open unrelated retained roots through the tagged Settings envelope.
        const storedSettings = encrypted ? { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'account_settings', material, payload: raw, randomBytes: length => new Uint8Array(length).fill(11),
        }) } : { t: 'plain' as const, v: raw };
        const mutations: string[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            // Other sync domains use POST for reads; count the actual ACP/source activation boundaries.
            if (init?.method === 'POST' && (path === ACP_CATALOG_ROWS_ROUTE_V1 || path === '/v2/account/settings'
                || path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']
                || path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'])) mutations.push(path);
            if (path === '/v1/account/encryption/currentness') return Response.json(encrypted
                ? { ...createPlainAccountEncryptionCurrentnessFixture({ settingsVersion }), mode: 'e2ee',
                    contentKeyFingerprint: fingerprint, recipientEnvelopeReadiness: { status: 'available' } }
                : createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: encrypted ? 'e2ee' : 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ version: settingsVersion, content: storedSettings });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(row);
            if (path === '/v1/artifacts') return Response.json([]);
            return new Response(null, { status: 404 });
        });
        if (encrypted) {
            expect(raw).not.toHaveProperty('acpCatalogSettingsV1');
            await disconnectActiveServerConnection();
            const credentials: AuthCredentials = material.type === 'dataKey'
                ? { ...credentialsFor('a'), encryption: {
                    publicKey: Buffer.from(contentKeyPair.publicKey).toString('base64'),
                    machineKey: Buffer.from(material.machineKey).toString('base64'),
                } }
                : { ...credentialsFor('a'), secret: Buffer.from(material.secret).toString('base64url') };
            await TokenStorage.setCredentialsForServerUrl('https://acp-home-a.example.test', { serverId: scope.serverId }, credentials);
            await restoreConnectionToActiveServer(credentials);
            getStorage().setState({ profileScope: scope, settingsScope: scope });
            if (material.type === 'dataKey') {
                const context = await captureLazyActionAccountContext(scope.serverId);
                try {
                    const resolved = await context.resolveAccountEncryption();
                    expect(resolved.encryption?.getContentPrivateKey()).toEqual(material.machineKey);
                    expect(resolved.encryption?.contentDataKey).toEqual(contentKeyPair.publicKey);
                } finally { context.dispose(); }
            }
        }
        const hook = await renderHook(() => useAcpCatalog(scope));
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toMatchObject(source !== 'personal-source'
            ? { scope, stale: false, catalog: { status: 'ready', revision: 'absent', source: 'fresh', sourceSettingsVersion: settingsVersion,
                record: { v: 1, definitions: [] } } }
            : { scope, stale: true, data: null, catalog: { status: 'unavailable', reason: 'saved-secret-unavailable' } }));
        expect(mutations).toEqual([]);
        expect(raw).toBe(retained);
        expect(row).toEqual({ status: 'absent' });
    });
    it('keeps configured Resume facts on the genuinely captured nonfocused Account scope supplied by the Run caller', async () => {
        const invoked = scope;
        scope = await activateHome('b');
        await refreshAcpCatalog(invoked);
        const options = { agentId: 'row-review', machineId: null, serverId: invoked.serverId,
            accountScope: invoked, settings: getStorage().getState().settings, enabled: false };
        const hook = await renderHook(() => useResumeCapabilityOptions(options));
        await waitForHomeGovernance(() => expect(hook.getCurrent().resumeCapabilityOptions.acpCatalogSnapshot).toMatchObject({ status: 'ready', revision: 3,
            record: { definitions: [expect.objectContaining({ id: 'row-review' })] } }));
    });
    it.each(['record', 'action', 'foreign-source'] as const)('promotes the captured personal bindings before atomically transferring the original ACP row and cleanup, then its numeric user delta (%s)', async (entry) => {
        scope = await activateHome('promotion', 'srv_acp_promotion_home');
        const { launch: _launch, ...predecessorDefinition } = definition;
        const source = { ...predecessorDefinition, id: 'kiro', name: 'kiro', title: 'Source Kiro', command: 'kiro-cli', args: ['acp'],
            transportProfile: 'kiro', env: { TOKEN: { t: 'savedSecret' as const, secretId: 'old-token' } } };
        raw = { acpCatalogSettingsV1: { v: 2, backends: [source] }, neighboringUnknown: { preserve: true },
            actionsSettingsV1: promotionActionsSettings,
            secrets: [{ id: 'old-token', name: 'Existing token', kind: 'token',
                encryptedValue: { _isSecretValue: true, value: 'old-token' }, createdAt: 1, updatedAt: 1 }] };
        row = { status: 'absent' };
        let settingsVersion = 4;
        let profileGuardRevision = 3;
        let sourceReads = 0;
        const promotions: ReturnType<typeof SharedSavedSecretPromoteInputV1Schema.parse>[] = [];
        const deltas: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>[] = [];
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeIdentityId } } });
        expect(tryWriteServerEnabledBitInPlace(features, 'teams', true)).toBe(true);
        expect(tryWriteServerEnabledBitInPlace(features, 'teams.credentialResources', true)).toBe(true);
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                expect(init?.method).not.toBe('POST');
                if (++sourceReads === 2 && entry === 'foreign-source') {
                    raw = { ...raw, acpCatalogSettingsV1: { v: 2, backends: [{ ...source, command: 'foreign-command' }] } };
                    settingsVersion += 1;
                }
                return Response.json({ version: settingsVersion, content: { t: 'plain', v: raw } });
            }
            if (path === PROFILE_ROWS_ROUTE_V1) return Response.json({ status: 'listed', rows: [], nextCursor: null,
                complete: true, referenceGuardRevision: profileGuardRevision, transferControl: { status: 'absent' }, diagnostics: [] });
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: profileGuardRevision });
            if (path === PROFILE_TRANSFER_ROUTE_V1 || path === REMOTE_HOST_ROWS_ROUTE_V1 || path === NOTIFICATION_CHANNELS_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/registry-sources`) return Response.json({ status: 'absent' });
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) return Response.json({ status: 'listed', rows: [], coverage: 'complete' });
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
            if (path === '/v1/account/saved-secrets/resources' || path === '/v1/account/saved-secrets/resources/materials') {
                const resources = promotions.map(input => ({
                    resourceId: input.resourceId, encryptionMode: 'plain', recipientEnvelope: null, storedContent: input.storedContent,
                    entry: { ref: formatSharedSavedSecretRefV1(input.resourceId), source: 'shared_resource', relationship: 'owner',
                        name: input.displayName, kind: input.kind, revision: 1, materialStatus: 'ready',
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                }));
                return Response.json({ resources: path.endsWith('/materials') ? resources : resources.map(resource => resource.entry) });
            }
            // Promotion inventories the Account's Machine Presets before it rewrites a reference; this Home has none.
            if (path === machinePresetActionEndpointPathV1('machines.presets.list')) return Response.json({ kind: 'listed', presets: [] });
            if (path === managedMachineActionEndpointPathV1('machines.managed.list')) return Response.json({ machines: [] });
            if (path === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.promote']) {
                const input = SharedSavedSecretPromoteInputV1Schema.parse(JSON.parse(String(init?.body)));
                promotions.push(input);
                expect(input.catalogMutations?.acp).toBeUndefined();
                expect(input.expectedSettingsVersion).toBe(4);
                expect(input.storedContent).toMatchObject({ t: 'plain', v: { value: 'old-token' } });
                expect(input.nextSettings).toMatchObject({ t: 'plain', v: { neighboringUnknown: { preserve: true } } });
                if (input.nextSettings?.t !== 'plain') throw new Error('Expected Plain source transaction');
                expect(input.nextSettings.v).toMatchObject({ acpCatalogSettingsV1: { v: 2, backends: [
                    expect.objectContaining({ title: 'Source Kiro', env: { TOKEN: { t: 'savedSecret',
                        secretId: formatSharedSavedSecretRefV1(input.resourceId) } } }),
                ] } });
                raw = input.nextSettings.v;
                settingsVersion += 1;
                profileGuardRevision += 1;
                return Response.json({ resourceId: input.resourceId, settingsVersion });
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    expect(promotions).toHaveLength(1);
                    const mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    deltas.push(mutation);
                    if (mutation.expectedRevision === 'absent') {
                        expect(mutation).toMatchObject({ source: 'predecessor', sourceSettingsVersion: 5,
                            content: { t: 'plain', v: { definitions: [{ title: 'Source Kiro', runtime: { stderrRules: KIRO_ACP_STDERR_RULES },
                                env: { TOKEN: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(promotions[0]!.resourceId) } } }] } },
                            settingsCleanup: { expectedSettingsVersion: 5 } });
                        if (mutation.settingsCleanup?.nextSettings?.t !== 'plain') throw new Error('Expected atomic Plain ACP cleanup');
                        expect(mutation.settingsCleanup.nextSettings.v).not.toHaveProperty('acpCatalogSettingsV1');
                        raw = mutation.settingsCleanup.nextSettings.v;
                        settingsVersion += 1;
                    } else {
                        expect(mutation.expectedRevision).toBe(0);
                        expect(mutation).not.toHaveProperty('settingsCleanup');
                    }
                    const revision = deltas.length - 1;
                    row = { status: 'present', revision, content: mutation.content };
                    return Response.json({ status: 'updated', revision, cursor: deltas.length });
                }
                return Response.json(row);
            }
            if (['/v1/account/entity-rows/mcp', '/v1/account/entity-rows/provider-connections',
                '/v1/account/entity-rows/connected-accounts/configurations', '/v1/account/entity-rows/connected-accounts/purposes'].includes(path)) {
                return Response.json({ status: 'absent' });
            }
            return new Response(null, { status: 404 });
        });
        const { transportProfile: _sourceTransport, command, args, ...sourceFields } = source;
        getStorage().getState().applySettingsForScope(scope, {
            ...getStorage().getState().settings, actionsSettingsV1: promotionActionsSettings,
        }, 4);
        const candidate = { ...sourceFields, launch: { kind: 'command' as const, command, args } };
        const record = { v: 1 as const, definitions: [{ ...candidate, title: 'User delta', runtime: { stderrRules: KIRO_ACP_STDERR_RULES } }] };
        if (entry === 'record') {
            await expect(writeAcpCatalogRecord(scope, { record, expectedRevision: 'absent' }))
                .rejects.toMatchObject({ code: 'settings-conflict' });
            expect(promotions).toEqual([]);
            expect(deltas).toEqual([]);
        }
        if (entry === 'foreign-source') {
            await expect(writeAcpCatalogRecord(scope, { record, expectedRevision: 'absent', sourceSettingsVersion: 4 }))
                .rejects.toMatchObject({ code: 'settings-conflict' });
            expect(promotions).toEqual([]);
            expect(deltas).toEqual([]);
            expect(row).toEqual({ status: 'absent' });
            expect(raw).toMatchObject({ acpCatalogSettingsV1: { backends: [expect.objectContaining({ command: 'foreign-command' })] },
                secrets: [expect.objectContaining({ id: 'old-token' })] });
            return;
        }
        if (entry === 'action') {
            const context = await captureLazyActionAccountContext(scope.serverId);
            try {
                await expect(updateAcpCatalogInContext(context, { expectedRevision: 'absent', sourceSettingsVersion: 4,
                    mutate: current => {
                        if (!current || typeof current !== 'object') throw new Error('Expected original rebound ACP source');
                        // The real Action callback receives the promoted original definitions, never the user's draft as baseline.
                        expect(Reflect.get(current, 'backends')).toEqual([expect.objectContaining({ title: 'Source Kiro',
                            env: { TOKEN: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(promotions[0]!.resourceId) } } })]);
                        return { v: 2, backends: [{ ...candidate, title: 'User delta', runtime: { stderrRules: KIRO_ACP_STDERR_RULES },
                            env: { TOKEN: { t: 'savedSecret', secretId: formatSharedSavedSecretRefV1(promotions[0]!.resourceId) } } }] };
                    } })).resolves.toMatchObject({ revision: 1 });
            } finally { context.dispose(); }
        } else {
            await expect(writeAcpCatalogRecord(scope, { record, expectedRevision: 'absent', sourceSettingsVersion: 4 }))
                .resolves.toMatchObject({ status: 'updated', revision: 1 });
        }
        expect(promotions).toHaveLength(1);
        expect(deltas).toHaveLength(2);
        expect(deltas[1]).toEqual(expect.objectContaining({ expectedRevision: 0, content: { t: 'plain', v: { v: 1,
            definitions: [expect.objectContaining({ title: 'User delta', env: { TOKEN: { t: 'savedSecret',
                secretId: formatSharedSavedSecretRefV1(promotions[0]!.resourceId) } } })] } } }));
        expect(raw).not.toHaveProperty('acpCatalogSettingsV1');
    });
    it('reads Voice Settings choices on the invoked nonfocused Home without borrowing the active Account', async () => {
        const invoked = scope;
        scope = await activateHome('b');
        const account = await captureLazyActionAccountContext(invoked.serverId);
        try {
            expect(account.readLiveSettings()).toBeNull();
            const settings = await account.readSettings();
            expect(await createVoiceAgentSettingsCatalogReader(account)(settings))
                .toMatchObject({ entries: expect.arrayContaining([expect.objectContaining({ backendTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:row-review' })]) });
        } finally { account.dispose(); }
    });
    it('transfers the exact complete predecessor before applying the user delta with the returned destination revision', async () => {
        raw = { acpCatalogSettingsV1: { v: 2, backends: [definition] }, neighboringUnknown: { preserve: true } };
        row = { status: 'absent' };
        const mutations: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                expect(init?.method).not.toBe('POST');
                return Response.json({ version: 4, content: { t: 'plain', v: raw } });
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    const mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    mutations.push(mutation);
                    row = { status: 'present', revision: mutations.length, content: mutation.content };
                    return Response.json({ status: 'updated', revision: mutations.length, cursor: mutations.length });
                }
                return Response.json(row);
            }
            return new Response(null, { status: 404 });
        });
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [{ ...definition, title: 'User edit' }] },
            expectedRevision: 'absent', sourceSettingsVersion: 4 })).resolves.toMatchObject({ status: 'updated', revision: 2 });
        expect(mutations).toHaveLength(2);
        expect(mutations[0]).toMatchObject({ expectedRevision: 'absent', source: 'predecessor', sourceSettingsVersion: 4,
            content: { t: 'plain', v: { definitions: [definition] } }, settingsCleanup: { expectedSettingsVersion: 4,
                nextSettings: { t: 'plain', v: { neighboringUnknown: { preserve: true } } } } });
        expect(mutations[1]).toMatchObject({ expectedRevision: 1, content: { t: 'plain', v: { definitions: [{ title: 'User edit' }] } } });
        expect(mutations[1]).not.toHaveProperty('source');
        expect(mutations[1]).not.toHaveProperty('settingsCleanup');
    });
    it.each(['exact-original', 'user-delta'] as const)('retains the original predecessor ACK when its captured Account retires before the next step (%s)', async (requested) => {
        raw = { acpCatalogSettingsV1: { v: 2, backends: [definition] }, neighboringUnknown: { preserve: true } };
        row = { status: 'absent' };
        let sourceVersion = 4;
        const mutations: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: sourceVersion }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                expect(init?.method).not.toBe('POST');
                return Response.json({ version: sourceVersion, content: { t: 'plain', v: raw } });
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    const mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    mutations.push(mutation);
                    if (mutation.settingsCleanup?.nextSettings?.t !== 'plain') throw new Error('Expected original-source Plain cleanup');
                    raw = mutation.settingsCleanup.nextSettings.v;
                    sourceVersion += 1;
                    row = { status: 'present', revision: 1, content: mutation.content };
                    // The server committed the original source; retirement must not erase that ACK.
                    await TokenStorage.removeCredentialsForServerUrl('https://acp-home-a.example.test', { serverId: scope.serverId });
                    return Response.json({ status: 'updated', revision: 1, cursor: 1 });
                }
                return Response.json(row);
            }
            return new Response(null, { status: 404 });
        });
        const write = writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [requested === 'exact-original'
            ? definition : { ...definition, title: 'Unacknowledged user delta' }] }, expectedRevision: 'absent', sourceSettingsVersion: 4 });
        if (requested === 'exact-original') {
            await expect(write).resolves.toMatchObject({ status: 'updated', revision: 1, cursor: 1,
                cleanup: { status: 'cleanup-pending', reason: 'history-incomplete' } });
        } else {
            await expect(write).rejects.toMatchObject({ code: 'scope-retired', cause: { revision: 1, reason: 'scope-retired' } });
        }
        expect(mutations).toHaveLength(1);
        expect(mutations[0]).toMatchObject({ expectedRevision: 'absent', source: 'predecessor', sourceSettingsVersion: 4,
            content: { t: 'plain', v: { definitions: [definition] } } });
        expect(row).toMatchObject({ status: 'present', revision: 1, content: { t: 'plain', v: { definitions: [definition] } } });
        expect(raw).toEqual({ neighboringUnknown: { preserve: true } });
        expect(getAcpCatalogSnapshot(scope)?.catalog).not.toMatchObject({ status: 'ready', revision: 1 });
    });
    it('atomically removes an empty retained source on the first explicit save while preserving neighboring raw Settings', async () => {
        raw = { acpCatalogSettingsV1: { v: 2, backends: [] }, neighboringUnknown: { preserve: true } };
        row = { status: 'absent' };
        const mutations: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                expect(init?.method).not.toBe('POST');
                return Response.json({ version: 4, content: { t: 'plain', v: raw } });
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    const mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    mutations.push(mutation);
                    row = { status: 'present', revision: 1, content: mutation.content };
                    return Response.json({ status: 'updated', revision: 1, cursor: 1 });
                }
                return Response.json(row);
            }
            return new Response(null, { status: 404 });
        });
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [definition] }, expectedRevision: 'absent', sourceSettingsVersion: 4 }))
            .resolves.toMatchObject({ status: 'updated' });
        expect(mutations).toHaveLength(1);
        expect(mutations[0]?.settingsCleanup).toEqual({ expectedSettingsVersion: 4,
            nextSettings: { t: 'plain', v: { neighboringUnknown: { preserve: true } } } });
        expect(raw).toHaveProperty('acpCatalogSettingsV1');
    });
    it.each([
        { maintenance: 'complete', surface: 'api' },
        { maintenance: 'incomplete', surface: 'api' },
        { maintenance: 'retired', surface: 'api' },
        { maintenance: 'incomplete', surface: 'ui' },
    ] as const)('preserves the acknowledged ACP transfer and reports history maintenance ($maintenance, $surface)', async ({ maintenance, surface }) => {
        raw = { acpCatalogSettingsV1: { v: 2, backends: [] }, neighboringUnknown: { preserve: true } };
        if (surface === 'ui') {
            const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
            const policy = ActionsSettingsV1Schema.parse({ v: 1, actions: {}, approvalWaivedSurfaces: {
                'agents.acp.backends.upsert': ['ui'],
            } });
            raw.actionsSettingsV1 = policy;
            getStorage().setState({ settings: { ...getStorage().getState().settings, actionsSettingsV1: policy } });
        }
        row = { status: 'absent' };
        let sourceVersion = 4;
        let acknowledged = false;
        const recorded = { t: 'plain' as const, v: raw };
        const historyMutations: ReturnType<typeof AccountSettingsV2HistoryMutationRequestSchema.parse>[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: sourceVersion }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ version: sourceVersion, content: { t: 'plain', v: raw } });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [{ version: 4,
                createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: JSON.stringify(recorded).length }] });
            if (path === '/v2/account/settings/history/4') return Response.json({ version: 4, createdAt: '2026-01-01T00:00:00.000Z', content: recorded });
            if (path === '/v2/account/settings/history/4/mutate') {
                expect(acknowledged).toBe(true);
                historyMutations.push(AccountSettingsV2HistoryMutationRequestSchema.parse(JSON.parse(String(init?.body))));
                if (maintenance === 'incomplete') return new Response(null, { status: 503 });
                return Response.json({ status: 'applied' });
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    const mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    row = { status: 'present', revision: 1, content: mutation.content };
                    if (mutation.settingsCleanup?.nextSettings?.t === 'plain') raw = mutation.settingsCleanup.nextSettings.v;
                    sourceVersion += 1;
                    acknowledged = true;
                    if (maintenance === 'retired') await TokenStorage.removeCredentialsForServerUrl('https://acp-home-a.example.test', { serverId: scope.serverId });
                    return Response.json({ status: 'updated', revision: 1, cursor: 1 });
                }
                return Response.json(row);
            }
            return new Response(null, { status: 404 });
        });
        const cleanup = maintenance === 'complete' ? { status: 'complete' }
            : { status: 'cleanup-pending', reason: 'history-incomplete' };
        if (surface === 'ui') {
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            await expect(createFrontDoorActionExecute(createDefaultActionExecutor())('agents.acp.backends.upsert', {
                backend: definition, expectedRevision: 'absent', sourceSettingsVersion: 4,
            }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: scope.serverId, expectedAccountId: scope.accountId }))
                .resolves.toMatchObject({ ok: true, result: { backend: { id: definition.id }, cleanup } });
        } else {
            await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [definition] }, expectedRevision: 'absent', sourceSettingsVersion: 4 }))
                .resolves.toMatchObject({ status: 'updated', revision: 1, cleanup });
        }
        expect(historyMutations).toEqual(maintenance === 'retired' ? [] : [expect.objectContaining({ operation: expect.objectContaining({ kind: 'normalize',
            removedRoots: ['acpCatalogSettingsV1'], transferredPrivateCatalogRevisions: { acp: 1 },
            content: { t: 'plain', v: raw } }) })]);
        expect(raw).not.toHaveProperty('acpCatalogSettingsV1');
        expect(row).toMatchObject({ status: 'present', revision: 1 });
    });
    it('leaves incomplete retained history to the source cutover: a later numeric write neither repeats it nor rereads to activate a source', async () => {
        raw = { acpCatalogSettingsV1: { v: 2, backends: [] }, neighboringUnknown: { preserve: true } };
        row = { status: 'absent' };
        const recorded = { t: 'plain' as const, v: raw };
        let sourceVersion = 4;
        let writes = 0;
        const historyMutations: ReturnType<typeof AccountSettingsV2HistoryMutationRequestSchema.parse>[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: sourceVersion }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') return Response.json({ version: sourceVersion, content: { t: 'plain', v: raw } });
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [{ version: 4,
                createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: JSON.stringify(recorded).length }] });
            if (path === '/v2/account/settings/history/4') return Response.json({ version: 4, createdAt: '2026-01-01T00:00:00.000Z', content: recorded });
            if (path === '/v2/account/settings/history/4/mutate') {
                historyMutations.push(AccountSettingsV2HistoryMutationRequestSchema.parse(JSON.parse(String(init?.body))));
                return historyMutations.length === 1 ? new Response(null, { status: 503 }) : Response.json({ status: 'applied' });
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    const mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    writes += 1;
                    if (mutation.settingsCleanup?.nextSettings?.t === 'plain') {
                        raw = mutation.settingsCleanup.nextSettings.v;
                        sourceVersion += 1;
                    }
                    row = { status: 'present', revision: writes, content: mutation.content };
                    return Response.json({ status: 'updated', revision: writes, cursor: writes });
                }
                return Response.json(row);
            }
            return new Response(null, { status: 404 });
        });
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [definition] }, expectedRevision: 'absent', sourceSettingsVersion: 4 }))
            .resolves.toMatchObject({ status: 'updated', revision: 1, cleanup: { status: 'cleanup-pending' } });
        expect(historyMutations).toHaveLength(1);
        expect(historyMutations[0]?.operation).toMatchObject({ kind: 'normalize', removedRoots: ['acpCatalogSettingsV1'], transferredPrivateCatalogRevisions: { acp: 1 } });
        const edited = await writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [{ ...definition, title: 'Explicit retry edit' }] }, expectedRevision: 1 });
        expect(edited).toMatchObject({ status: 'updated', revision: 2 });
        expect(edited).not.toHaveProperty('cleanup');
        expect(historyMutations).toHaveLength(1);
        expect(writes).toBe(2);
        expect(raw).not.toHaveProperty('acpCatalogSettingsV1');
    });
    it('captures complete shared-resource revision proofs for every active ACP env reference', async () => {
        const ref = formatSharedSavedSecretRefV1('catalog-token');
        const next = { ...definition, env: { TOKEN: { t: 'savedSecret' as const, secretId: ref } } };
        let mutation: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse> | undefined;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/saved-secrets/resources') return Response.json({ resources: [{
                ref, source: 'shared_resource', relationship: 'owner', name: 'Token', kind: 'token', revision: 5,
                materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
            }] });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    mutation = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    row = { status: 'present', revision: 4, content: mutation.content };
                    return Response.json({ status: 'updated', revision: 4, cursor: 4 });
                }
                return Response.json(row);
            }
            return new Response(null, { status: 404 });
        });
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [next] }, expectedRevision: 3 }))
            .resolves.toMatchObject({ status: 'updated' });
        expect(mutation).toMatchObject({ referencedSavedSecretIds: [ref], savedSecretRevisions: [{ resourceId: 'catalog-token', expectedRevision: 5 }] });
    });
    it('refuses SCM Settings admission when captured destination inventory is incomplete', async () => {
        row = { status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, definitions: [definition, { id: 'broken' }] } } };
        const account = await captureLazyActionAccountContext(scope.serverId);
        try {
            const selected = encodeScmDiffSummaryModelOverride({ backendTargetKey: 'backend:row-review:configured:row-review', modelId: 'default' });
            expect(await createScmDiffSummarySettingsCatalogReader(account)(getStorage().getState().settings, selected)).toBeNull();
        } finally { account.dispose(); }
    });
    it('retires captured Voice Settings choices on catalog-only loading without advancing Settings', async () => {
        await refreshAcpCatalog(scope);
        const account = await captureLazyActionAccountContext(scope.serverId);
        try {
            const settings = getStorage().getState().settings;
            const catalog = await createVoiceAgentSettingsCatalogReader(account)(settings);
            expect(catalog?.isCurrent(settings)).toBe(true);
            const pending = createDeferred<Response>();
            const requested = createDeferred<void>();
            setRuntimeFetch(async url => {
                const path = new URL(String(url)).pathname;
                if (path === ACP_CATALOG_ROWS_ROUTE_V1) { requested.resolve(); return pending.promise; }
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                return new Response(null, { status: 404 });
            });
            const refreshing = refreshAcpCatalog(scope);
            await requested.promise;
            expect(getAcpCatalogSnapshot(scope)?.catalog.status).toBe('loading');
            expect(catalog?.isCurrent(settings)).toBe(false);
            pending.resolve(Response.json(row));
            await refreshing;
            expect(getStorage().getState().settings).toBe(settings);
        } finally { account.dispose(); }
    });
    it('refuses a direct numeric-CAS write against incomplete destination inventory before issuing a mutation', async () => {
        let posts = 0;
        const retained = { v: 1, definitions: [definition, { id: 'unknown-neighbor', env: { TOKEN: { t: 'savedSecret', secretId: 'hidden-reference' } } }] };
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') { posts += 1; return Response.json({ status: 'updated', revision: 4, cursor: 4 }); }
                return Response.json({ status: 'present', revision: 3, content: { t: 'plain', v: retained } });
            }
            return new Response(null, { status: 404 });
        });
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [definition] }, expectedRevision: 3 }))
            .rejects.toMatchObject({ code: 'incomplete-inventory' });
        expect(posts).toBe(0);
        expect(retained.definitions).toHaveLength(2);
    });
    it('admits Voice Settings configured choices from captured destination rows and refuses incomplete facts', async () => {
        const secondDefinition = { ...definition, id: 'second-review', name: 'second-review', title: 'Second review' };
        row = { status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, definitions: [definition, secondDefinition] } } };
        const account = await captureLazyActionAccountContext(scope.serverId);
        try {
            const settings = getStorage().getState().settings;
            const reader = createVoiceAgentSettingsCatalogReader(account);
            const admitted = await reader(settings);
            expect(admitted?.isCurrent(settings)).toBe(true);
            const entries = admitted?.entries;
            expect(entries).toEqual(expect.arrayContaining([definition, secondDefinition].map(entry => expect.objectContaining({
                backendTargetKey: `agent:happier.agent.custom-acp/custom-acp:definition:${entry.id}`, title: entry.title,
            }))));
            expect(entries?.filter(entry => entry.identity?.pluginId === 'happier.agent.custom-acp')
                .map(entry => entry.backendTargetKey)).toEqual([
                    'agent:happier.agent.custom-acp/custom-acp:definition:row-review',
                    'agent:happier.agent.custom-acp/custom-acp:definition:second-review',
                ]);
            row = { status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, definitions: [definition, { id: 'broken' }] } } };
            // Since 572f6780f34, incomplete ACP facts retain choices but refuse configured mutation currentness.
            const incomplete = await reader(settings);
            expect(incomplete).not.toBeNull();
            expect(incomplete?.isCurrent(settings)).toBe(false);
        } finally { account.dispose(); }
    });
    it('retires a captured Voice Settings catalog when the Account disables its selected Agent', async () => {
        const account = await captureLazyActionAccountContext(scope.serverId);
        try {
            const current = getStorage().getState().settings;
            const settings = { ...current, voice: { ...current.voice,
                executionMachine: { ...current.voice.executionMachine, mode: 'fixed' as const, machineId: null },
            } };
            const catalog = await createVoiceAgentSettingsCatalogReader(account)(settings);
            const selected = catalog?.entries.find(entry => entry.isBuiltIn && entry.backendTargetKey !== null);
            if (!catalog || !selected?.backendTargetKey) throw new Error('Expected the real built-in catalog');
            expect(catalog.isCurrent(settings)).toBe(true);
            expect(catalog.isCurrent({ ...settings, backendEnabledByTargetKey: {
                ...settings.backendEnabledByTargetKey, [selected.backendTargetKey]: false,
            } })).toBe(false);
        } finally { account.dispose(); }
    });
    it('resolves exact Voice start targets from destination rows without the raw Settings root', async () => {
        const resumable = { ...definition, capabilities: { ...definition.capabilities, supportsLoadSession: true } };
        row = { status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, definitions: [resumable] } } };
        await refreshAcpCatalog(scope);
        expect(await resolveVoiceConfiguredAgentTarget({ machineId: null, selection: {
            agentId: 'row-review', agentTargetKey: 'backend:row-review:configured:row-review', agentIdentity: null,
        } })).toMatchObject({ ok: true, kind: 'catalog', backendTarget: { kind: 'backend', backendId: 'row-review', configuredBackendId: 'row-review' } });
    });
    it('requires destination row facts for configured resume rather than raw Settings', async () => {
        row = { status: 'present', revision: 3, content: { t: 'plain', v: { v: 1,
            definitions: [{ ...definition, capabilities: { ...definition.capabilities, supportsLoadSession: true } }] } } };
        await refreshAcpCatalog(scope);
        const options = { accountSettings: {}, acpCatalogSnapshot: getAcpCatalogSnapshot(scope)!.catalog };
        expect(canAgentResume('acp:row-review', options)).toBe(true);
    });
    it('does not give retained raw Settings resume authority when destination facts are unavailable', () => {
        const resumable = { ...definition, capabilities: { ...definition.capabilities, supportsLoadSession: true } };
        const options = { accountSettings: { acpCatalogSettingsV1: { v: 2, backends: [resumable] } },
            acpCatalogSnapshot: { status: 'unavailable' as const, reason: 'account-mode-mismatch' } };
        expect(canAgentResume('acp:row-review', options)).toBe(false);
    });
    it('updates the synchronous configured Agent consumer without advancing Settings and reuses unchanged rows', async () => {
        const settings = getStorage().getState().settings;
        await refreshAcpCatalog(scope);
        const first = getAcpCatalogSnapshot(scope);
        expect(first?.catalog.status).toBe('ready');
        expect(getResolvedBackendCatalogEntries({ enabledAgentIds: [], acpCatalogSnapshot: first!.catalog })).toMatchObject([{ backendId: 'row-review', title: 'Row review' }]);
        await refreshAcpCatalog(scope);
        expect(getAcpCatalogSnapshot(scope)?.data).toBe(first?.data);
        row = { status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, definitions: [{ ...definition, title: 'Updated review' }] } } };
        await refreshAcpCatalog(scope);
        expect(getResolvedBackendCatalogEntries({ enabledAgentIds: [], acpCatalogSnapshot: getAcpCatalogSnapshot(scope)!.catalog })).toMatchObject([{ title: 'Updated review' }]);
        expect(getStorage().getState().settings).toBe(settings);
    });
    it('verifies fresh absence and preserves retained source through a read-only repair projection', async () => {
        row = { status: 'absent' };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'ready', revision: 'absent', sourceSettingsVersion: 4, record: { v: 1, definitions: [] } } });
        raw = { acpCatalogSettingsV1: { v: 2, backends: [{ ...definition, launch: undefined, auth: { support: 'status_only', statusCommand: ['check'] } }] } };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'partial', reason: 'incomplete-inventory' } });
        expect(raw.acpCatalogSettingsV1).toMatchObject({ backends: [{ id: 'row-review', auth: { statusCommand: ['check'] } }] });
        raw = { acpCatalogSettingsV1: { v: 9, backends: [] } };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'unavailable', reason: 'unsupported-source-version' } });
        row = { status: 'deleted', revision: 9 };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'ready', revision: 9, record: { definitions: [] } } });
    });
    it('receives catalog-only Account wakes while Settings and unrelated domain snapshots remain unchanged', async () => {
        await (await import('@/sync/sync')).sync.awaitBootstrapForegroundAcquisition();
        const release = observeAcpCatalog(scope);
        try {
            await vi.waitFor(() => expect(getAcpCatalogSnapshot(scope)?.catalog.status).toBe('ready'));
            const settingsVersion = getStorage().getState().settingsVersion;
            const first = getAcpCatalogSnapshot(scope);
            row = { status: 'present', revision: 5, content: { t: 'plain', v: { v: 1, definitions: [{ ...definition, title: 'Woken review' }] } } };
            publishHomeAccountChange(scope.serverId, [ACP_CATALOG_ACCOUNT_ROW_KEY_V1]);
            expect(getAcpCatalogSnapshot(scope)).toMatchObject({ catalog: { status: 'loading' }, data: first?.data });
            await vi.waitFor(() => expect(getAcpCatalogSnapshot(scope)?.catalog).toMatchObject({ status: 'ready', revision: 5 }));
            const refreshed = getAcpCatalogSnapshot(scope);
            publishHomeAccountChange(scope.serverId, ['unrelated-session']);
            expect(getAcpCatalogSnapshot(scope)).toBe(refreshed);
            expect(getStorage().getState().settingsVersion).toBe(settingsVersion);
        } finally { release(); }
    });
    it('writes current ACP ciphertext after the Home switches policy and still opens the predecessor row', async () => {
        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(4) };
        const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint);
        row = { status: 'present', revision: 3, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material,
            payload: { v: 1, definitions: [definition] }, randomBytes: length => new Uint8Array(length).fill(11) }) } };
        let accepted: ReturnType<typeof AcpCatalogRowMutationV1Schema.parse>['content'] | undefined;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/account/encryption/currentness') return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(),
                mode: 'e2ee', contentKeyFingerprint: fingerprint, accountScopedWriteV2At: 1, recipientEnvelopeReadiness: { status: 'available' } });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method !== 'POST') return Response.json(row);
                accepted = AcpCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body))).content;
                return Response.json({ status: 'updated', revision: 4, cursor: 4 });
            }
            if (path === '/v1/artifacts') return Response.json([]);
            return new Response(null, { status: 404 });
        });
        await disconnectActiveServerConnection();
        const credentials: AuthCredentials = { ...credentialsFor('a'), secret: Buffer.from(material.secret).toString('base64url') };
        await TokenStorage.setCredentialsForServerUrl('https://acp-home-a.example.test', { serverId: scope.serverId }, credentials);
        await restoreConnectionToActiveServer(credentials);
        getStorage().setState({ settingsScope: scope });
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'ready', record: { definitions: [definition] } } });
        const updated = { ...definition, title: 'Updated review' };
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [updated] }, expectedRevision: 3 }))
            .resolves.toMatchObject({ status: 'updated', revision: 4 });
        if (accepted?.t !== 'encrypted') throw new Error('Expected the Home to receive an encrypted ACP row');
        expect(openAccountScopedBlobCiphertext({ kind: ACP_CATALOG_ACCOUNT_CIPHER_KIND_V1,
            material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(material.secret) }, ciphertext: accepted.c }))
            .toMatchObject({ format: 'account_scoped_v2', value: { v: 1, definitions: [updated] } });
        row = { status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, definitions: [definition] } } };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'unavailable', reason: 'account-mode-mismatch' } });
    });
    it('rejects mode mismatch before disclosure and does not publish a response from a retired Account', async () => {
        row = { status: 'present', revision: 3, content: { t: 'encrypted', c: 'opaque' } };
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'unavailable' } });
        const pending = createDeferred<Response>();
        let issued = false;
        const original = scope;
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) { issued = true; return pending.promise; }
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/artifacts') return Response.json([]);
            return new Response(null, { status: 404 });
        });
        const loading = refreshAcpCatalog(original);
        await vi.waitFor(() => expect(issued).toBe(true));
        scope = await activateHome('b');
        await TokenStorage.setCredentialsForServerUrl('https://acp-home-a.example.test', { serverId: original.serverId }, credentialsFor('replacement'));
        pending.resolve(Response.json({ status: 'present', revision: 9, content: { t: 'plain', v: { v: 1, definitions: [definition] } } }));
        await loading;
        expect(getAcpCatalogSnapshot(original)?.catalog.status).not.toBe('ready');
        expect(getAcpCatalogSnapshot(scope)).toBeNull();
    });
    it('writes the row once with its captured revision and preserves unknown outcome for a lost response', async () => {
        let mutation: unknown;
        let posts = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1 && init?.method === 'POST') {
                posts += 1;
                mutation = JSON.parse(String(init.body));
                throw new Error('fixture_response_lost');
            }
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(row);
            return new Response(null, { status: 404 });
        });
        await expect(writeAcpCatalogRecord(scope, { record: { v: 1, definitions: [definition] }, expectedRevision: 3 }))
            .rejects.toMatchObject({ code: 'outcome_unknown' });
        expect(posts).toBe(1);
        expect(mutation).toEqual({ expectedRevision: 3, referencedSavedSecretIds: [], savedSecretRevisions: [],
            content: { t: 'plain', v: { v: 1, definitions: [definition] } } });
        expect(raw).toEqual({});
    });
});
