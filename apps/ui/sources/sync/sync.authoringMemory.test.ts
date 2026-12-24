import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDataKeyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resetAccountSettingsRawSnapshotsForTests } from './engine/settings/accountSettingsRawSnapshot';
import tweetnacl from 'tweetnacl';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    AccountSettingsV2UpdateRequestSchema} from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import {
    AuthoringMemoryMutationRequestV1Schema,
    buildProjectLastOpenedMemoryKeyV1,
    type AuthoringMemoryContentV1,
} from '@happier-dev/protocol/account/authoringMemory';
import {
    LastUsedProfileSchema} from '@happier-dev/protocol/account/authoringMemory';
import { admitAccountWritePolicy,
    openAccountScopedBlobCiphertext,
    sealAccountScopedBlobCiphertext} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@/encryption/base64';
import { encodeUTF8 } from '@/encryption/text';
import { loadAuthoringMemoryProjection, saveAuthoringMemoryProjection } from './domains/state/authoringMemoryPersistence';
import { getPersistenceStorage } from './domains/state/persistenceStorage';
import { createAccountSettingsScope, type AccountSettingsScope } from './domains/settings/scope/accountSettingsScope';
import type { Settings } from './domains/settings/settings';
import { profileDefaults } from './domains/profiles/profile';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createDeferred } from '@/dev/testkit';
import {
    disableWorkspaceSyncRelationshipAction, enableWorkspaceSyncRelationshipAction, terminateWorkspaceSyncRelationship,
} from './ops/actions/workspaceSyncRelationshipActions';

// MMKV/native SDK and the prepared HTTP adapter are the real system boundaries.
vi.mock('react-native-mmkv', () => {
    class MMKV {
        private readonly values = new Map<string, string>();
        getString(key: string) { return this.values.get(key); }
        set(key: string, value: string) { this.values.set(key, value); }
        delete(key: string) { this.values.delete(key); }
        getAllKeys() { return [...this.values.keys()]; }
        clearAll() { this.values.clear(); }
        trim() {}
    }
    return { MMKV };
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' } });
});
// Sync's eager UI imports include this platform SDK; markdown is not exercised.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown SDK is outside authoring-memory runtime tests'); },
}));
const network = vi.hoisted(() => ({ request: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>() }));
vi.mock('@/sync/api/session/apiSocket', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/api/session/apiSocket')>();
    vi.spyOn(actual.apiSocket, 'createRequestForPreparedTarget').mockImplementation(() => network.request);
    return actual;
});

import './syncEngine';
import { sync, type SyncServerTarget } from './sync';
import { storage } from './domains/state/storage';
import { Encryption } from './encryption/encryption';
import { StaleServerGenerationError, ServerFetchAbortedForServerSwitchError } from './http/client';

// Initialize incumbent owner state, without replacing any internal operation.
type AuthoringRuntimeTestAccess = {
    bootstrapSync: () => Promise<void>;
    credentials: AuthCredentials | undefined;
    pendingSettingsScope: AccountSettingsScope | null;
    pendingSettings: Partial<Settings>;
    appliedServerTarget: SyncServerTarget | null;
    authoringMemoryRuntime: unknown;
    projectAccountRowsRuntime: unknown;
    encryption: Encryption | null;
    settingsSecretsKey: Uint8Array | null;
    settingsSecretsReadKeys: ReadonlyArray<Uint8Array>;
};
const owner = sync as unknown as AuthoringRuntimeTestAccess;
const original = { credentials: owner.credentials, pendingSettingsScope: owner.pendingSettingsScope,
    pendingSettings: owner.pendingSettings,
    appliedServerTarget: owner.appliedServerTarget, authoringMemoryRuntime: owner.authoringMemoryRuntime,
    projectAccountRowsRuntime: owner.projectAccountRowsRuntime,
    encryption: owner.encryption, settingsSecretsKey: owner.settingsSecretsKey,
    settingsSecretsReadKeys: owner.settingsSecretsReadKeys };
const originalSettings = { settings: storage.getState().settings, settingsVersion: storage.getState().settingsVersion,
    settingsScope: storage.getState().settingsScope, profileScope: storage.getState().profileScope,
    projectAccountRows: storage.getState().projectAccountRows, isDataReady: storage.getState().isDataReady };

afterEach(() => {
    resetAccountSettingsRawSnapshotsForTests();
    Object.assign(owner, original);
    storage.getState().resetAuthoringMemory();
    storage.setState(originalSettings);
    network.request.mockReset();
    vi.unstubAllGlobals();
    if (vi.isMockFunction(console.error)) vi.mocked(console.error).mockRestore();
});

describe('Sync authoring-memory runtime', () => {
    it.each(['scope', 'transport'] as const)('settles unavailable Project %s without starting Account I/O', async missing => {
        owner.credentials = { token: 'unavailable-project-account' };
        owner.projectAccountRowsRuntime = null;
        owner.pendingSettingsScope = missing === 'scope' ? null
            : createAccountSettingsScope('https://project-unavailable.test', 'unavailable-project-account');
        owner.appliedServerTarget = null;
        await expect(sync.refreshProjectAccountRows()).resolves.toEqual({
            status: 'unavailable', reason: 'project_account_home_unavailable',
        });
        expect(network.request).not.toHaveBeenCalled();
    });
    it('leaves Project row convergence to push after successful relationship lifecycle Actions', async () => {
        owner.credentials = { token: 'relationship-account' };
        owner.pendingSettings = {};
        owner.appliedServerTarget = { serverId: 'https://relationship.test', serverUrl: 'https://relationship.test', generation: 1 };
        const scope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'relationship-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        owner.pendingSettingsScope = scope;
        owner.projectAccountRowsRuntime = null;
        await storage.getState().activateSettingsScope(scope);
        storage.setState({ profileScope: scope, projectAccountRows: null });
        network.request.mockImplementation(async path => {
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            throw new Error(`Unexpected lifecycle request: ${path}`);
        });
        const input = { controllerMachineId: 'machine', relationshipId: 'relationship' };
        for (const [run, output] of [
            [disableWorkspaceSyncRelationshipAction, { v: 1, relationshipId: 'relationship', enabled: false }],
            [enableWorkspaceSyncRelationshipAction, { v: 1, relationshipId: 'relationship', enabled: true }],
            [terminateWorkspaceSyncRelationship, { v: 1, relationshipId: 'relationship', terminated: true }],
        ] as const) {
            await expect(run(input, null, async () => ({ ok: true, result: output }))).resolves.toEqual({ ok: true, ...output });
        }
        expect(network.request.mock.calls).toEqual([]);
    });
    it('retains an admitted Project census only across transient reads and revokes it for auth or Account-mode changes', async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
        onTestFinished(() => { clock.mockRestore(); });
        owner.credentials = { token: 'project-admission-account' };
        owner.pendingSettings = {};
        owner.appliedServerTarget = { serverId: 'https://project-admission.test', serverUrl: 'https://project-admission.test', generation: 1 };
        const scope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'project-admission-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        owner.pendingSettingsScope = scope;
        owner.projectAccountRowsRuntime = null;
        owner.authoringMemoryRuntime = null;
        await storage.getState().activateSettingsScope(scope);
        storage.setState({ profileScope: scope, projectAccountRows: null });
        const ref = { id: 'accepted', serverId: scope.serverId, machineId: 'm1', rootPath: '/repo', createdAtMs: 1 };
        const validator = 'W/"project-rows-v1-' + 'a'.repeat(64) + '"';
        let rowStatus = 200;
        let mode: 'plain' | 'e2ee' = 'plain';
        let pendingRows: ReturnType<typeof createDeferred<Response>> | null = null;
        network.request.mockImplementation(async (path, init) => {
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness' && mode === 'plain') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [{
                key: buildProjectLastOpenedMemoryKeyV1({ serverId: scope.serverId, projectKey: ref.id }),
                revision: 1, content: { t: 'plain', v: 42 },
            }] });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/project-rows/list' && pendingRows) {
                expect(JSON.parse(String(init?.body))).toMatchObject({ validator });
                return pendingRows.promise;
            }
            if (path === '/v1/account/project-rows/list' && rowStatus === 204) {
                expect(JSON.parse(String(init?.body))).toMatchObject({ validator });
                return new Response(null, { status: 204 });
            }
            if (path === '/v1/account/project-rows/list') return rowStatus === 200
                ? Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [ref] }), { headers: { ETag: validator } })
                : Response.json({}, { status: rowStatus });
            throw new Error(`Unexpected Project admission request: ${path}`);
        });

        await sync.refreshProjectAccountRows();
        const admitted = storage.getState().projectAccountRows?.workspaceRefs;
        expect(admitted).toEqual([ref]);
        pendingRows = createDeferred<Response>();
        const refreshing = sync.refreshProjectAccountRows();
        await vi.waitFor(() => expect(storage.getState().projectAccountRows?.status).toBe('loading'));
        expect(storage.getState().projectAccountRows?.workspaceRefs).toBe(admitted);
        expect(storage.getState().projectAccountRows?.coverage).toBe('complete');
        clock.mockReturnValue(1_500);
        pendingRows.resolve(new Response(null, { status: 204 }));
        pendingRows = null;
        await refreshing;
        expect(storage.getState().projectAccountRows?.status).toBe('ready');
        const refreshed = storage.getState().projectAccountRows?.workspaceRefs;
        expect(refreshed).toBe(admitted);
        expect(storage.getState().projectAccountRows?.lastReadyAtMs).toBe(1_500);
        clock.mockReturnValue(2_000);
        rowStatus = 503;
        await expect(sync.refreshProjectAccountRows()).rejects.toThrow();
        const transient = storage.getState().projectAccountRows;
        clock.mockReturnValue(3_000);
        const rowReads = () => network.request.mock.calls.filter(([path]) => path === '/v1/account/project-rows/list').length;
        const readsBeforeRecency = rowReads();
        // A real memory observation invokes Sync's production recency wiring; no row read succeeds.
        await sync.applyAuthoringMemoryDelta({});
        await vi.waitFor(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([{ ...ref, lastOpenedAtMs: 42 }]));
        expect(rowReads()).toBe(readsBeforeRecency);
        expect(storage.getState().projectAccountRows).toMatchObject({ status: 'error', coverage: 'complete', lastReadyAtMs: 1_500 });
        clock.mockReturnValue(4_000);
        rowStatus = 204;
        await sync.refreshProjectAccountRows();
        expect(rowReads()).toBe(readsBeforeRecency + 1);
        expect(storage.getState().projectAccountRows).toMatchObject({ status: 'ready', coverage: 'complete', lastReadyAtMs: 4_000,
            workspaceRefs: [{ ...ref, lastOpenedAtMs: 42 }] });
        rowStatus = 401;
        await expect(sync.refreshProjectAccountRows()).rejects.toThrow();
        const refused = storage.getState().projectAccountRows;

        rowStatus = 200;
        await sync.refreshProjectAccountRows();
        expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([{ ...ref, lastOpenedAtMs: 42 }]);
        sync.reconfigureAuthoringMemoryForAccountMode(owner.credentials, 'e2ee');
        const afterModeSwitch = storage.getState().projectAccountRows;
        // A newly read E2EE mode without Account material is not a transient outage.
        mode = 'e2ee';
        await expect(sync.refreshProjectAccountRows()).rejects.toThrow();
        expect(transient?.workspaceRefs).toBe(refreshed);
        expect(refused?.workspaceRefs ?? []).toEqual([]);
        expect(refused?.coverage).not.toBe('complete');
        expect(afterModeSwitch).toBeNull();
        expect(transient).toMatchObject({ status: 'error', coverage: 'complete' });
        expect(storage.getState().projectAccountRows?.workspaceRefs ?? []).toEqual([]);
        expect(storage.getState().projectAccountRows?.coverage).not.toBe('complete');
    });
    it('starts independent Account projection reads while Settings is pending, keeping Sessions and readiness behind Settings', async () => {
        // Capability HTTP reads are outside the prepared Account adapter. An
        // unsupported endpoint disables optional projections without live I/O.
        vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }));
        owner.credentials = { token: 'bootstrap-independent-account' };
        owner.encryption = null;
        owner.settingsSecretsKey = null;
        owner.settingsSecretsReadKeys = [];
        owner.pendingSettings = {};
        owner.appliedServerTarget = { serverId: 'https://bootstrap-independent.test', serverUrl: 'https://bootstrap-independent.test', generation: 1 };
        const scope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'bootstrap-independent-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        owner.pendingSettingsScope = scope;
        owner.authoringMemoryRuntime = null;
        owner.projectAccountRowsRuntime = null;
        await storage.getState().activateSettingsScope(scope);
        storage.setState({ profileScope: scope, isDataReady: false });
        const requests: string[] = [];
        let releaseSettings!: () => void;
        const settingsResponse = new Promise<void>(resolve => { releaseSettings = resolve; });
        network.request.mockImplementation(async (requestPath, init) => {
            const path = new URL(requestPath, 'https://bootstrap-independent.test').pathname;
            requests.push(path);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: scope.accountId });
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/account/settings' && init?.method !== 'POST') {
                await settingsResponse;
                return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            }
            const bootstrapResponse = createEmptyAccountBootstrapHttpResponse(path, init);
            if (bootstrapResponse) return bootstrapResponse;
            // Refused optional reads settle at the genuine HTTP boundary; all Sync
            // orchestration, queues, parsing, and state owners remain real.
            return Response.json({ error: 'not_authorized' }, { status: 401 });
        });

        const bootstrap = owner.bootstrapSync();
        try {
            await vi.waitFor(() => expect(requests).toContain('/v2/account/settings'));
            await vi.waitFor(() => expect(requests).toContain('/v1/account/profile'));
            expect(requests.some(path => /^\/v[12]\/sessions(?:\/(?:active|query))?(?:\?|$)/.test(path))).toBe(false);
            expect(storage.getState().isDataReady).toBe(false);
        } finally {
            releaseSettings();
            await bootstrap;
        }
        expect(storage.getState().isDataReady).toBe(true);
        await vi.waitFor(() => expect(requests.some(path => /^\/v[12]\/sessions(?:\/(?:active|query))?(?:\?|$)/.test(path))).toBe(true));
    });

    it('loads accepted Project rows when optional authoring-memory storage returns 404, while memory writes still fail', async () => {
        const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {});
        owner.credentials = { token: 'project-independent-account' };
        owner.encryption = null;
        owner.settingsSecretsKey = null;
        owner.settingsSecretsReadKeys = [];
        owner.pendingSettings = {};
        owner.appliedServerTarget = { serverId: 'https://project-independent.test', serverUrl: 'https://project-independent.test', generation: 1 };
        const scope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'project-independent-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        owner.pendingSettingsScope = scope;
        owner.authoringMemoryRuntime = null;
        owner.projectAccountRowsRuntime = null;
        await storage.getState().activateSettingsScope(scope);
        storage.setState({ profileScope: scope, projectAccountRows: null });
        const ref = { id: 'accepted', serverId: scope.serverId, machineId: 'm1', rootPath: '/repo', createdAtMs: 1 };
        let memoryAvailable = false;
        network.request.mockImplementation(async (path, init) => {
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/authoring-memory') return memoryAvailable ? Response.json({ rows: [{
                key: buildProjectLastOpenedMemoryKeyV1({ serverId: scope.serverId, projectKey: ref.id }),
                revision: 1, content: { t: 'plain', v: 42 },
            }] }) : Response.json({}, { status: 404 });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [ref] }));
            if (path === '/v2/account/settings' && init?.method !== 'POST') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/push-tokens?projectionVersion=2') return Response.json({}, { status: 404 });
            throw new Error(`Unexpected independent Project request: ${path}`);
        });

        await sync.refreshAccountSettingsFromServer(1, scope);
        await vi.waitFor(() => expect(storage.getState().projectAccountRows?.status).toBe('ready'));
        expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([ref]);
        await expect(sync.applyAuthoringMemoryDelta({ lastUsedProfile: 'must-not-write' })).rejects.toThrow();
        expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([ref]);
        expect(storage.getState().authoringMemory.lastUsedProfile).toBeNull();
        expect(diagnostics.mock.calls.some(call => String(call[0]).includes('Sync.projectAccountRows.bootstrap'))).toBe(false);
        memoryAvailable = true;
        await sync.refreshAccountSettingsFromServer(1, scope);
        await vi.waitFor(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toEqual([{ ...ref, lastOpenedAtMs: 42 }]));
    });

    it.each([StaleServerGenerationError, ServerFetchAbortedForServerSwitchError])('retires a failed bootstrap quietly and recovers on the next settings refresh: %s', async (Failure) => {
        const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {});
        owner.credentials = { token: 'authoring-cancelled-account' };
        owner.encryption = null;
        owner.settingsSecretsKey = null;
        owner.settingsSecretsReadKeys = [];
        owner.pendingSettings = {};
        owner.appliedServerTarget = { serverId: 'https://authoring-cancelled.test', serverUrl: 'https://authoring-cancelled.test', generation: 1 };
        const scope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'authoring-cancelled-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        owner.pendingSettingsScope = scope;
        owner.authoringMemoryRuntime = null;
        await storage.getState().activateSettingsScope(scope);
        let cancelled = true;
        network.request.mockImplementation(async (path, init) => {
            if (path === '/v1/account/encryption') {
                return Response.json({ mode: 'plain', updatedAt: 1 });
            }
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/authoring-memory') {
                if (cancelled) throw new Failure();
                return Response.json({ rows: [
                    { key: 'lastUsedProfile', revision: 1, content: { t: 'plain', v: 'current-profile' } },
                ] });
            }
            if (path === '/v2/account/settings' && init?.method !== 'POST') {
                return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            }
            if (path === '/v1/push-tokens?projectionVersion=2') return Response.json({}, { status: 404 });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            throw new Error(`Unexpected bootstrap request: ${path}`);
        });

        await sync.refreshAccountSettingsFromServer(1, scope);
        await vi.waitFor(() => expect(owner.authoringMemoryRuntime).toBeNull());
        expect(storage.getState().authoringMemory.lastUsedProfile).toBeNull();
        expect(diagnostics).not.toHaveBeenCalled();

        cancelled = false;
        owner.appliedServerTarget = { ...owner.appliedServerTarget, generation: 2 };
        await sync.refreshAccountSettingsFromServer(1, scope);
        await vi.waitFor(() => expect(storage.getState().authoringMemory.lastUsedProfile).toBe('current-profile'));
    });

    it('bootstraps current authoring memory without a second Settings document read', async () => {
        owner.credentials = { token: 'settings-single-read-account' };
        owner.encryption = null;
        owner.settingsSecretsKey = null;
        owner.settingsSecretsReadKeys = [];
        owner.pendingSettings = {};
        owner.appliedServerTarget = { serverId: 'https://settings-single-read.test', serverUrl: 'https://settings-single-read.test', generation: 1 };
        const scope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'settings-single-read-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        owner.pendingSettingsScope = scope;
        owner.authoringMemoryRuntime = null;
        await storage.getState().activateSettingsScope(scope);
        let documentReads = 0;
        let rowsRead = false;
        network.request.mockImplementation(async (path, init) => {
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }));
            if (path === '/v1/account/authoring-memory') { rowsRead = true; return Response.json({ rows: [] }); }
            if (path === '/v2/account/settings' && init?.method !== 'POST') {
                documentReads++;
                return Response.json({ content: { t: 'plain', v: { analyticsOptOut: true } }, version: 1 });
            }
            if (path === '/v1/push-tokens?projectionVersion=2') return Response.json({}, { status: 404 });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            throw new Error(`Unexpected request: ${path}`);
        });
        await sync.refreshAccountSettingsFromServer(1, scope);
        await vi.waitFor(() => expect(rowsRead).toBe(true));
        await owner.authoringMemoryRuntime;
        expect(documentReads).toBe(1);
    });

    it('refreshes ordinary Account Settings quietly when authoring-memory storage is unavailable and retries the next refresh', async () => {
        const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {});
        owner.credentials = { token: 'settings-independent-account' };
        owner.encryption = null;
        owner.settingsSecretsKey = null;
        owner.settingsSecretsReadKeys = [];
        owner.pendingSettings = {};
        owner.appliedServerTarget = { serverId: 'https://settings-independent.test', serverUrl: 'https://settings-independent.test', generation: 1 };
        const scope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'settings-independent-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        owner.pendingSettingsScope = scope;
        owner.authoringMemoryRuntime = null;
        await storage.getState().activateSettingsScope(scope);
        let unavailable = true;
        network.request.mockImplementation(async (path, init) => {
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/authoring-memory') return unavailable
                ? Response.json({ error: 'authoring_memory_storage_unavailable' }, { status: 503 })
                : Response.json({ rows: [{ key: 'lastUsedProfile', revision: 1, content: { t: 'plain', v: 'recovered-profile' } }] });
            if (path === '/v2/account/settings' && init?.method !== 'POST') {
                return Response.json({ content: { t: 'plain', v: { analyticsOptOut: true } }, version: 1 });
            }
            if (path === '/v1/push-tokens?projectionVersion=2') return Response.json({}, { status: 404 });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            throw new Error(`Unexpected independent Settings request: ${path}`);
        });

        await sync.refreshAccountSettingsFromServer(1, scope);

        expect(storage.getState().settingsVersion).toBe(1);
        expect(storage.getState().settings.analyticsOptOut).toBe(true);
        await expect(sync.applyAuthoringMemoryDelta({ lastUsedProfile: 'must-not-write' })).rejects.toThrow();
        expect(storage.getState().authoringMemory.lastUsedProfile).toBeNull();
        expect(diagnostics).not.toHaveBeenCalled();

        unavailable = false;
        await sync.refreshAccountSettingsFromServer(1, scope);
        await vi.waitFor(() => expect(storage.getState().authoringMemory.lastUsedProfile).toBe('recovered-profile'));
    });

    it('writes current memory without importing or mutating old Settings aliases under E2EE', async () => {
        const machineKey = new Uint8Array(32).fill(7);
        const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
        const material = { type: 'dataKey', machineKey } as const;
        const sealSettings = (raw: Record<string, unknown>) => ({ t: 'encrypted' as const,
            c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material, payload: raw,
                randomBytes: (length) => new Uint8Array(length).fill(9) }) });
        const unrelatedSecretBag = { secret: { _isSecretValue: true, value: 'must-remain-exactly-raw' },
            futureOpaque: [false, { future: 'unchanged' }] };
        let raw: Record<string, unknown> = { lastUsedProfile: 'legacy-profile', unrelatedSecretBag };
        let settingsVersion = 6;
        let row: AuthoringMemoryContentV1 | null = null;
        owner.credentials = { token: 'e2ee-retirement-account', encryption: {
            machineKey: encodeBase64(machineKey, 'base64'), publicKey: encodeBase64(publicKey, 'base64'),
        } };
        owner.encryption = await Encryption.createFromContentKeyPair({ machineKey, publicKey });
        owner.settingsSecretsKey = new Uint8Array(32).fill(10);
        owner.settingsSecretsReadKeys = [owner.settingsSecretsKey];
        owner.appliedServerTarget = { serverId: 'https://e2ee-retirement.test', serverUrl: 'https://e2ee-retirement.test', generation: 1 };
        owner.pendingSettingsScope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'e2ee-account');
        owner.authoringMemoryRuntime = null;
        network.request.mockImplementation(async (path, init) => {
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json({ ...createDataKeyAccountEncryptionCurrentnessFixture({ machineKey, publicKey }), settingsVersion });
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v2/account/settings') {
                if (init?.method !== 'POST') return Response.json({ content: sealSettings(raw), version: settingsVersion });
                const body = AccountSettingsV2UpdateRequestSchema.parse(JSON.parse(String(init.body)));
                expect(body.expectedVersion).toBe(settingsVersion);
                if (body.content?.t !== 'encrypted') throw new Error('Expected E2EE retirement envelope');
                const opened = openAccountScopedBlobCiphertext({ kind: 'account_settings', material, ciphertext: body.content.c });
                if (!opened || !opened.value || typeof opened.value !== 'object' || Array.isArray(opened.value)) throw new Error('Expected readable raw settings');
                raw = opened.value as Record<string, unknown>;
                settingsVersion++;
                return Response.json({ success: true, version: settingsVersion });
            }
            if (path === '/v1/account/authoring-memory/lastUsedProfile') {
                if (init?.method !== 'POST') return Response.json(row ? { status: 'present', revision: 0, content: row } : { status: 'absent' });
                row = AuthoringMemoryMutationRequestV1Schema.parse(JSON.parse(String(init.body))).content;
                return Response.json({ status: 'updated', revision: 0, cursor: 1 });
            }
            if (path === '/v1/push-tokens?projectionVersion=2') return Response.json({}, { status: 404 });
            throw new Error(`Unexpected retirement request: ${path}`);
        });

        await sync.applyAuthoringMemoryDelta({ lastUsedProfile: 'legacy-profile' });

        expect(raw).toEqual({ lastUsedProfile: 'legacy-profile', unrelatedSecretBag });
        expect(settingsVersion).toBe(6);
        expect(row).toMatchObject({ t: 'encrypted' });
        expect(storage.getState().authoringMemory.lastUsedProfile).toBe('legacy-profile');
    });

    it('hydrates remembered choices synchronously for the exact Account/Home before transport', () => {
        const serverUrl = 'https://offline-authoring-home.test';
        const scope = createAccountSettingsScope(serverUrl, 'offline-account');
        if (!scope) throw new Error('Expected valid Account/Home scope');
        saveAuthoringMemoryProjection(scope, {
            recentMachinePaths: [{ machineId: 'machine', path: '/work/project' }],
            lastUsedProfile: 'remembered-profile',
            lastEngineSelectionsByScopeV1: {},
        });
        const token = `hdr.${encodeBase64(encodeUTF8(JSON.stringify({ sub: 'offline-account' })), 'base64')}.sig`;
        const credentials: AuthCredentials = { token, secret: 'unused' };
        sync.hydrateLocalState(credentials, { serverId: serverUrl, serverUrl, generation: 1 });
        expect(storage.getState().authoringMemory).toMatchObject({
            recentMachinePaths: [{ machineId: 'machine', path: '/work/project' }], lastUsedProfile: 'remembered-profile',
        });
        sync.hydrateLocalState(credentials, { serverId: 'https://different-home.test', serverUrl: 'https://different-home.test', generation: 2 });
        expect(storage.getState().authoringMemory.lastUsedProfile).toBeNull();
        expect(storage.getState().authoringMemory.recentMachinePaths).toEqual([]);
    });

    it('bootstraps and commits a keyless plain row through the prepared Home request', async () => {
        owner.credentials = { token: 'authoring-runtime-account' };
        owner.appliedServerTarget = { serverId: 'https://authoring-home.test', serverUrl: 'https://authoring-home.test', generation: 1 };
        owner.pendingSettingsScope = createAccountSettingsScope(owner.appliedServerTarget.serverId, 'account-a');
        owner.authoringMemoryRuntime = null;
        let profile: string | null = null;
        network.request.mockImplementation(async (path, init) => {
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/authoring-memory/lastUsedProfile') {
                if (init?.method !== 'POST') return Response.json(profile === null
                    ? { status: 'absent' }
                    : { status: 'present', revision: 0, content: { t: 'plain', v: profile } });
                const body = AuthoringMemoryMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
                if (body.content?.t !== 'plain') throw new Error('Plain Account must commit a plain envelope');
                profile = LastUsedProfileSchema.parse(body.content.v);
                return Response.json({ status: 'updated', revision: 0, cursor: 1 });
            }
            throw new Error(`Unexpected Home request: ${path}`);
        });

        await sync.applyAuthoringMemoryDelta({ lastUsedProfile: 'profile-new' });
        expect(profile).toBe('profile-new');
        expect(storage.getState().authoringMemory.lastUsedProfile).toBe('profile-new');
        expect(loadAuthoringMemoryProjection(owner.pendingSettingsScope!)).toMatchObject({ lastUsedProfile: 'profile-new' });

        const unchanged = storage.getState().authoringMemory;
        const persistence = vi.spyOn(getPersistenceStorage(), 'set');
        try {
            await sync.applyAuthoringMemoryDelta({ lastUsedProfile: 'profile-new' });
            expect(storage.getState().authoringMemory).toBe(unchanged);
            expect(persistence.mock.calls.filter(([key]) => key.startsWith('authoring-memory:'))).toEqual([]);
        } finally {
            persistence.mockRestore();
        }
    });
});
