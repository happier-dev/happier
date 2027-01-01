import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { createDeferred, createMachineFixture, countStoreNotifications, flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';
import { createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { configureConnectedServerSocketBoundary, createServerAccountConnectionProbeHttpResponse, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { publishMachineContributionRegistryProjectionRefresh, publishMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { Encryption } from '@/sync/encryption/encryption';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { AccessibleMachineAccessV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import type { Socket } from 'socket.io-client';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import type { InvalidateSync } from '@/utils/sessions/sync';
import { projectLegacySessionAccessCapabilitiesV1, projectSessionAccessCapabilitiesV1} from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        params: { id: 'machine-without-daemon-state' },
    }).module);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => {
    await disposeHome?.(); disposeHome = undefined;
    const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
    await serverScopedRpcSocketPool.stopAll();
});

describe('Machine census membership through public Sync and real stores', () => {
    it('opens exact Project rows while the focused Home census is unavailable', async () => {
        const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
        const { ProjectAccountRowReadRequestV1Schema } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const accountId = 'exact-project-rows-account';
        const serverId = 'srv_exact_project_rows';
        const workspace = { id: 'checkout-1', serverId, machineId: 'machine-1', rootPath: '/project', createdAtMs: 1 };
        const checkoutKey = { kind: 'workspace-ref', serverId, id: workspace.id } as const;
        const defaultsKey = { kind: 'project-session-defaults', serverId, projectKey: 'project-1' } as const;
        const cipher = createProjectAccountRowCipherV1({ mode: 'plain' });
        const rows = [
            { key: checkoutKey, revision: 1, content: cipher.seal({ key: checkoutKey, value: workspace }) },
            { key: defaultsKey, revision: 2, content: cipher.seal({ key: defaultsKey, value: {} }) },
        ];
        const paths: string[] = [];
        const fixture = await restoreServerAccountForTest({
            serverUrl: 'https://exact-project-rows.example.test', serverIdentityId: serverId, accountId,
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ version: 0, updatedAt: 1 }));
                if (path === '/v1/account/profile') return Response.json({ id: accountId });
                if (path === '/v1/account/project-rows/list') {
                    paths.push('list');
                    return Response.json({}, { status: 503 });
                }
                if (path === '/v1/account/project-rows/read') {
                    const { key } = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    paths.push(key.kind);
                    const row = rows.find(row => row.key.kind === key.kind);
                    return Response.json(row ? { status: 'present', row } : { status: 'absent' });
                }
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? null;
            },
        });
        disposeHome = fixture.dispose;
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createUiProjectAccountRowsClient } = await import('@/sync/api/projects/projectAccountRowsClient');
        const account = await captureLazyActionAccountContext(fixture.home.id);
        try {
            const client = createUiProjectAccountRowsClient(account);
            await expect(client.readSessionDefaults({ serverId, projectKey: defaultsKey.projectKey })).resolves.toEqual({ revision: 2, defaults: {} });
            await expect(client.readWorkspaceRef({ serverId, machineId: workspace.machineId, rootPath: workspace.rootPath, workspaceId: workspace.id })).resolves.toEqual(workspace);
            await vi.waitFor(() => expect(paths).toContain('list'));
            expect(paths.filter(path => path !== 'list')).toEqual(['project-session-defaults', 'workspace-ref']);
        } finally {
            account.dispose();
        }
    });

    describe('cold UI restore across the real per-test device reset', () => {
        const accountId = 'cold-ui-census-account';
        const serverUrl = 'https://cold-ui-census.example.test';
        const homeIdentityId = normalizeServerIdentityIdCapability('srv_cold_ui_census');
        if (!homeIdentityId) throw new Error('Cold restore fixture requires a valid Home identity');
        const secret = new Uint8Array(32).fill(73);
        let row: import('@/sync/engine/machines/syncMachines').FetchedMachineRow;
        let firstRestoreCompleted = false;
        beforeAll(async () => {
            const publisher = await Encryption.create(secret);
            const key = new Uint8Array(32).fill(74);
            const envelope = encodeBase64(await publisher.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
            const fixture = createMachineFixture({ id: 'cold-ui-census-machine', active: true, activeAt: Date.now(),
                daemonState: { status: 'running' } });
            const codec = await publisher.openEncryption(key);
            const [metadata, daemonState] = await codec.encrypt([fixture.metadata, fixture.daemonState]);
            row = { ...createPlainMachineRowFixture({ id: fixture.id, accountId, machine: fixture }),
                metadata: encodeBase64(metadata!, 'base64'), daemonState: encodeBase64(daemonState!, 'base64'),
                storageMode: 'e2ee', dataEncryptionKey: envelope,
                keyBasis: { dataEncryptionKey: envelope, metadataVersion: fixture.metadataVersion, daemonStateVersion: fixture.daemonStateVersion },
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId, displayName: 'Test Account' },
                    role: 'manage', resourceMode: 'e2ee', accessState: 'ready' }) };
        });

        // Separate cases deliberately use the production Vitest beforeEach device
        // reset. A same-test reconnect would omit the failing lifetime boundary.
        it.each([0, 1])('person restore %i publishes the retained Home Machine and follows descriptor adoption', async attempt => {
            if (attempt === 1) expect(firstRestoreCompleted).toBe(true);
            const credentials = { token: `e30.${btoa(JSON.stringify({ sub: accountId, attempt }))}.signature`,
                secret: encodeBase64(secret, 'base64url') };
            const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
            const { ProjectAccountRowReadRequestV1Schema, buildProjectAccountRowPhysicalKeyV1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
            const projectCipher = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret },
                randomBytes: length => new Uint8Array(length).fill(75) });
            const workspaceRef = { id: `cold-ui-workspace-${attempt}`, serverId: homeIdentityId,
                machineId: row.id, rootPath: `/cold-project-${attempt}`, createdAtMs: 1 };
            const workspaceKey = { kind: 'workspace-ref' as const, serverId: homeIdentityId, id: workspaceRef.id };
            const workspaceRow = { key: workspaceKey, revision: 0, content: projectCipher.seal({ key: workspaceKey, value: workspaceRef }) };
            let accountSocket: Socket | undefined;
            const boundary = installDisconnectedServerSocketBoundary(socket => {
                accountSocket = socket;
                configureConnectedServerSocketBoundary(socket);
            }, { serverUrl, token: credentials.token });
            let workspaceRows = [workspaceRow];
            let changes: import('@/sync/api/types/apiTypes').ApiChangeEntry[] = [];

            const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
            setRuntimeFetch(async (input, init) => {
                const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: homeIdentityId }, auth: { keyChallenge: { v2: true } } },
                }));
                if (path === '/v1/auth/challenge') return Response.json({
                    challengeId: `cold-ui-challenge-${attempt}`, nonce: 'cold-ui-nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: serverUrl, serverIdentityId: homeIdentityId },
                });
                if (path === '/v1/auth') return Response.json({ token: credentials.token });
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
                if (path === '/v1/account/profile') return Response.json({ id: accountId });
                if (path === '/v1/machines') return Response.json([row]);
                if (path === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: workspaceRows });
                if (path === '/v1/account/project-rows/read') {
                    const request = ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body)));
                    const found = workspaceRows.find(row => buildProjectAccountRowPhysicalKeyV1(request.key) === buildProjectAccountRowPhysicalKeyV1(row.key));
                    return Response.json(found ? { status: 'present', row: found } : { status: 'absent' });
                }
                if (path === '/v2/changes') {
                    const { CHANGES_AFTER_CURSOR_HTTP_HEADER, ChangesResponseSchema } = await import('@happier-dev/protocol/changes');
                    const after = new Headers(init?.headers).get(CHANGES_AFTER_CURSOR_HTTP_HEADER);
                    return Response.json(ChangesResponseSchema.parse({ changes: changes.filter(change => change.cursor > Number(after ?? 0)),
                        nextCursor: changes.at(-1)?.cursor ?? 0 }), {
                        ...(after === null ? {} : { headers: { [CHANGES_AFTER_CURSOR_HTTP_HEADER]: after } }),
                    });
                }
                return createServerAccountConnectionProbeHttpResponse(path)
                    ?? createEmptyAccountBootstrapHttpResponse(path, init)
                    ?? new Response('{}', { status: 404 });
            });
            const { connectUiPersonActionClient } = await import('@/dev/testkit/actionClientIntegrationTestkit');
            disposeHome = async () => { boundary.dispose(); };
            const client = await connectUiPersonActionClient({ serverUrl, accountSecret: secret });
            disposeHome = async () => { try { await client.close(); } finally { boundary.dispose(); } };
            const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
            expect(getServerProfileById(client.serverId)?.serverIdentityId).toBe(homeIdentityId);
            // The person client's mounted UI reads its credential from this
            // learned Home scope after the basic connection has bootstrapped.
            const { TokenStorage, areCredentialsEqual } = await import('@/auth/storage/tokenStorage');
            expect(areCredentialsEqual(await TokenStorage.getCredentialsForServerUrl(serverUrl), credentials)).toBe(true);
            const { sync } = await import('@/sync/sync');
            const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
            const { readScopedAccountEncryption } = await import('@/sync/encryption/scopedAccountEncryption');
            const owner = readScopedAccountEncryption(client.serverId);
            expect(getSyncSingleton()).toBe(sync);
            expect(sync.encryption).toBe(owner);
            expect(owner?.getMachineEncryptionContext(row.id)?.isCurrent()).toBe(true);
            expect(storage.getState().machines[row.id]).toMatchObject({ availability: { kind: 'available' },
                daemonState: { status: 'running' } });
            expect(client.isMachineActive(row.id)).toBe(true);
            const projectRows = await sync.projectAccountRowsOwnerFor({ serverId: client.serverId, accountId });
            if (!projectRows) throw new Error('Restored Account has no Project rows owner');
            expect((await projectRows.read()).workspaceRefs).toEqual([workspaceRef]);
            expect(await projectRows.waitForWorkspaceRef({ serverId: homeIdentityId, workspaceId: workspaceRef.id,
                machineId: workspaceRef.machineId, rootPath: workspaceRef.rootPath })).toEqual(workspaceRef);
            // Features can first publish the authenticated descriptor after bootstrap.
            // The composed UI client must carry the app's Home-change lifecycle too.
            const profiles = await import('@/sync/domains/server/serverProfiles');
            await profiles.reconcileServerProfileHomeConnectionDescriptor({ serverUrl,
                observedServerIdentityId: homeIdentityId,
                descriptor: { v: 1, homeServerIdentityId: homeIdentityId, canonicalServerUrl: serverUrl,
                    revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] },
            });
            const selected = profiles.getActiveServerSnapshot();
            const connection = await import('@/sync/runtime/orchestration/connectionManager');
            await vi.waitFor(() => expect(connection.getAppliedActiveServerSnapshot()).toMatchObject({
                serverId: selected.serverId, generation: selected.generation,
            }));
            const { apiSocket } = await import('@/sync/api/session/apiSocket');
            await vi.waitFor(() => expect(apiSocket.getAccountEncryptionObservationBinding(credentials)).not.toBeNull());
            const openedRef = { ...workspaceRef, id: `${workspaceRef.id}-opened`, rootPath: `${workspaceRef.rootPath}/opened` };
            const openedKey = { ...workspaceKey, id: openedRef.id };
            workspaceRows = [...workspaceRows, { key: openedKey, revision: 1,
                content: projectCipher.seal({ key: openedKey, value: openedRef }) }];
            const { ProjectAccountRowChangeHintV1Schema } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
            changes = [{ cursor: 1, changedAt: 1, kind: 'account', entityId: buildProjectAccountRowPhysicalKeyV1(openedKey),
                hint: ProjectAccountRowChangeHintV1Schema.parse({ projectAccountRow: true, key: openedKey, revision: 1 }) }];
            const { UpdateContainerSchema } = await import('@happier-dev/protocol/updates');
            if (!accountSocket) throw new Error('Person restore did not connect its Account socket');
            for (const listener of accountSocket.listenersAny()) listener('update', UpdateContainerSchema.parse({
                id: 'cold-ui-opened-row', seq: 1, createdAt: 1,
                body: { t: 'account-change', changeKinds: ['account'], entityIds: [changes[0]!.entityId] },
            }));
            await vi.waitFor(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toContainEqual(openedRef));
            firstRestoreCompleted = true;
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps a fresh %s embed Machine wake inside its existing Session corridor without repeating the initial snapshot', async (encryptionMode) => {
        const { sync } = await import('@/sync/sync');
        const { createEmbedEncryption } = await import('@/embed/encryption/createEmbedEncryption');
        const encryption = await createEmbedEncryption();
        const sessionDataKey = new Uint8Array(32).fill(61);
        const [{ sealEncryptedDataKeyEnvelopeV1}, { sealSessionOwnerMetadataEnvelopeV1}, { SessionOwnerMetadataV1Schema}] = await Promise.all([import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1'), import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1'), import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1')]);
        const { loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const sessionKey = encryptionMode === 'e2ee' ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session',
            suite: 'other',
            kem: await loadXWingDraft11(),
            dataKey: sessionDataKey, recipientPublicKey: decodeBase64(encryption.embedPublicKey, 'base64url'),
            randomBytes: length => new Uint8Array(length).fill(62),
        }), 'base64') : undefined;
        const writer = await Encryption.create(new Uint8Array(32).fill(63));
        await writer.initializeSessions(new Map([['embed-wake', sessionDataKey]]));
        const cipher = writer.getSessionEncryption('embed-wake')!;
        const metadata = encryptionMode === 'e2ee'
            ? await cipher.encryptRaw(projectSessionSharedMetadataV1({ metadata: { flavor: 'codex' } }))
            : JSON.stringify({ path: '/repo', host: 'test', name: 'Embedded' });
        const messages = encryptionMode === 'e2ee' ? [{ id: 'first-input', seq: 1, localId: null, createdAt: 1,
            messageRole: 'user', content: { t: 'encrypted', c: await cipher.encryptRaw({ role: 'user', content: { type: 'text', text: 'Analyse this lead' } }) } }] : [];
        writer.removeSessionEncryption('embed-wake');
        const sessionRecord = SessionCurrentProjectionRecordV1Schema.parse({
            id: 'embed-wake', createdAt: 1, updatedAt: 1, seq: messages.length, active: false, activeAt: 0,
            encryptionMode, dataEncryptionKey: null, metadataLayoutVersion: encryptionMode === 'e2ee' ? 1 : 0,
            metadataVersion: 1, metadata,
            ...(encryptionMode === 'e2ee' ? { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { path: '/repo' } }),
                material: { type: 'legacy', secret: new Uint8Array(32).fill(63) },
                randomBytes: length => new Uint8Array(length).fill(64),
            }) } : {}),
            agentStateVersion: 0, agentState: null, share: null, responsibleAccountId: null, responsibleAccount: null,
            effectiveAccess: encryptionMode === 'e2ee'
                ? { v: 1, level: 'owner', sources: [{ kind: 'owner' }], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) }
                : { v: 1, level: 'view', sources: [], capabilities: projectLegacySessionAccessCapabilitiesV1({ level: 'view' }) },
        });
        const requests: string[] = [];
        let cursor = 40;
        const { AccountApiTokenSelfV1Schema } = await import('@happier-dev/protocol/auth/accountApiTokens');
        const initialConfig = { v: 1 as const, ui: { attachments: true }, newChat: null,
            organization: { folderId: null, tagIds: [] }, style: null };
        let embedConfig: import('@happier-dev/protocol/embed').EmbedConfigV1 = initialConfig;
        let holdSelf: Promise<void> | null = null;
        let socket: Socket | undefined;
        const boundary = installDisconnectedServerSocketBoundary(current => { socket = current; });
        vi.stubGlobal('window', { location: { pathname: '/embed/session/embed-wake' }, localStorage: globalThis.localStorage,
            addEventListener: vi.fn(), removeEventListener: vi.fn() });
        vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
            const url = new URL(String(input));
            requests.push(url.pathname);
            if (url.pathname === '/v1/auth/api-tokens/self') {
                const response = Response.json(AccountApiTokenSelfV1Schema.parse({
                accountId: 'embed-wake-account', accountEncryptionMode: encryptionMode,
                credentialId: '00000000-0000-4000-8000-000000000001', parentTokenId: null, expiresAt: null,
                grant: { v: 1, actions: { families: ['session_transcripts'], ids: [] },
                    targets: { sessions: ['embed-wake'], machines: [] }, approve: false,
                    origins: ['https://allowed.example'], models: null, permissionModes: null, create: null }, embedConfig,
                }));
                if (holdSelf) await holdSelf;
                return response;
            }
            if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (url.pathname === '/v2/cursor') return Response.json({ cursor, changesFloor: 0 });
            // A child Session credential cannot read the Account's Machine feed.
            if (url.pathname === '/v2/changes') return Response.json({ changes: [], nextCursor: cursor });
            if (url.pathname === '/v2/sessions/embed-wake') return Response.json({ session: sessionRecord });
            if (url.pathname === '/v1/sessions/embed-wake/turns') return Response.json({ v: 1, sessionId: 'embed-wake', updatedAt: 1, turns: [] });
            if (url.pathname === '/v1/sessions/embed-wake/messages') return Response.json({ messages, nextAfterSeq: null });
            if (url.pathname === '/v2/sessions/embed-wake/pending') return Response.json({ pending: [], pendingVersion: 0 });
            throw new Error(`Account request escaped embed: ${url.pathname}`);
        }));
        const { createEmbedSessionRuntime } = await import('@/embed/runtime/createEmbedSessionRuntime');
        const endpointUrl = 'https://embed-wake.example.test';
        const runtime = createEmbedSessionRuntime({ encryption, endpointUrl });
        // Observe the real public hydration result without replacing or repeating admission.
        const hydrateSession = vi.spyOn(sync, 'ensureSessionVisibleForMessageRoute');
        try {
            await runtime.initialize({ parentOrigin: 'https://allowed.example', sessionId: 'embed-wake', credential: {
                token: 'hap_v1_child', expiresAt: new Date(Date.now() + 900_000).toISOString(),
                ...(sessionKey ? { sessionKey } : {}),
            } });
            const admission = hydrateSession.mock.results[0];
            const hydrationResult = admission?.type === 'return' ? await admission.value : undefined;
            expect(runtime.getSnapshot().phase, JSON.stringify({ error: runtime.getSnapshot().error,
                hydrationResult, requests })).toBe('ready');
            expect(requests.filter(path => path === '/v2/cursor')).toHaveLength(1);
            expect(requests.indexOf('/v2/cursor')).toBeLessThan(requests.indexOf('/v2/sessions/embed-wake'));
            requests.length = 0;
            // The ready embed already owns its exact reader; warm route acquisition must
            // hand that reader to the same snapshot owner without another HTTP request.
            const { resolveHydratedServerIdForRouteResult } = await import('@/hooks/session/routeHydrationSnapshot');
            let readSessionEncryption: (() => ReturnType<Encryption['getSessionEncryption']>) | undefined;
            const hydrated = await sync.ensureSessionVisibleForMessageRoute('embed-wake', {
                serverId: endpointUrl,
                onHydratedSessionReader: read => { readSessionEncryption = read; },
            });
            expect(storage.getState().sessionMessages['embed-wake']?.isLoaded).toBe(true);
            if (encryptionMode === 'e2ee') expect(storage.getState().sessionMessages['embed-wake']?.messageIdsOldestFirst).toHaveLength(1);
            expect(hydrated.kind).toBe('available');
            if (hydrated.kind !== 'available') throw new Error('Expected an admitted Session');
            if (encryptionMode === 'e2ee') {
                expect(resolveHydratedServerIdForRouteResult('embed-wake', endpointUrl, hydrated)).toBeNull();
            }
            expect(resolveHydratedServerIdForRouteResult('embed-wake', endpointUrl, hydrated, readSessionEncryption)).toBe(endpointUrl);
            expect(requests).toEqual([]);
            cursor = 41;
            const { UpdateContainerSchema } = await import('@happier-dev/protocol/updates');
            for (const listener of socket!.listenersAny()) listener('update', UpdateContainerSchema.parse({
                id: 'embed-machine-wake', seq: 1, createdAt: 1,
                body: { t: 'account-change', changeKinds: ['machine'], entityIds: ['not-in-child-scope'] },
            }));
            await sync.resumeSync('changes-catch-up');
            expect(requests.filter(path => path !== '/v2/changes')).toEqual([]);
            expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1);
            const before = runtime.getSnapshot();
            requests.length = 0;
            embedConfig = { ...initialConfig, ui: { attachments: false }, style: { v: 1, mode: 'dark' } };
            for (const listener of socket!.listenersAny()) listener('ephemeral', { type: 'api-token-embed-config-changed' });
            await vi.waitFor(() => expect(runtime.getSnapshot().self?.embedConfig).toEqual(embedConfig));
            expect(runtime.getSnapshot().credential).toBe(before.credential);
            expect(runtime.getSnapshot().presentationTargetKey).toBe(before.presentationTargetKey);
            expect(runtime.getSnapshot().phase).toBe('ready');
            expect(requests).toEqual(['/v1/auth/api-tokens/self']);
            let publications = 0;
            const unsubscribe = runtime.subscribe(() => { publications += 1; });
            for (const listener of socket!.listenersAny()) listener('ephemeral', { type: 'api-token-embed-config-changed' });
            await vi.waitFor(() => expect(requests).toHaveLength(2));
            await flushHookEffects();
            expect(publications).toBe(0);
            unsubscribe();
            const heldRead = createDeferred<void>();
            holdSelf = heldRead.promise;
            requests.length = 0;
            const wake = () => { for (const listener of socket!.listenersAny()) listener('ephemeral', { type: 'api-token-embed-config-changed' }); };
            wake();
            await vi.waitFor(() => expect(requests).toHaveLength(1));
            embedConfig = { ...initialConfig, style: { v: 1, mode: 'light' } };
            for (let index = 0; index < 10; index += 1) wake();
            expect(requests).toHaveLength(1);
            holdSelf = null;
            heldRead.resolve();
            await vi.waitFor(() => expect(runtime.getSnapshot().self?.embedConfig).toEqual(embedConfig));
            expect(requests).toEqual(['/v1/auth/api-tokens/self', '/v1/auth/api-tokens/self']);
            runtime.dispose();
            requests.length = 0;
            wake();
            await flushHookEffects();
            expect(requests).toEqual([]);
        } finally {
            hydrateSession.mockRestore();
            runtime.dispose();
            sync.disposeEmbedSession();
            boundary.dispose();
            installDisconnectedServerSocketBoundary();
            vi.unstubAllGlobals();
        }
    });

    it('shows projected Kept deadlines on Home without hydrating offline Machines and preserves legacy exact reads', async () => {
        const accountId = 'machine-detail-cost-account';
        const keptDueAtMs = 1234;
        const fleet = Array.from({ length: 515 }, (_, index) => {
            const id = `machine-${index}`;
            return createPlainMachineRowFixture({ id, accountId, machine: createMachineFixture({
                id, active: index < 18, daemonState: { status: 'running', ...(index === 514 ? { keptDueAtMs } : {}) },
                ...(index === 513 ? { metadata: createMachineMetadataFixture({ keptDueAtMs, displayName: 'Projected deadline' }) } : {}),
                ...(index === 514 ? { metadata: createMachineMetadataFixture({ displayName: 'Legacy deadline' }) } : {}),
            }) });
        });
        const target = fleet[514]!;
        const machineId = target.id;
        const neverPublishedId = 'machine-without-daemon-state';
        fleet.push(createPlainMachineRowFixture({ id: neverPublishedId, accountId, machine: createMachineFixture({
            id: neverPublishedId, active: false, daemonState: null, daemonStateVersion: 0,
        }) }));
        const requested: string[] = [];
        const censusReads: Array<{ scope: string | null; offlineBytes: number }> = [];
        const selections: string[][] = [];
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const home = await restoreServerAccountForTest({
            serverUrl: 'https://machine-detail-cost.example.test', accountId,
            request: async (input, init) => {
                const url = new URL(String(input));
                requested.push(url.pathname);
                if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (url.pathname === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (url.pathname === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
                if (url.pathname === '/v1/machines') {
                    const scope = url.searchParams.get('daemonStateScope');
                    const rows = scope === 'active'
                        ? fleet.map(row => row.active ? row : { ...row, daemonState: null })
                        : fleet;
                    const offlineBytes = rows.reduce((bytes, row) =>
                        bytes + (!row.active && row.daemonState ? new TextEncoder().encode(row.daemonState).length : 0), 0);
                    censusReads.push({ scope, offlineBytes });
                    return Response.json(rows);
                }
                if (url.pathname === '/v1/machines/read-batch') {
                    selections.push(JSON.parse(String(init?.body)).machineIds);
                    return createMachineReadBatchResponseFixture(init?.body, id =>
                        fleet.find(row => row.id === id) ?? null);
                }
                return createEmptyAccountBootstrapHttpResponse(url.pathname, init);
            },
        });
        disposeHome = home.dispose;
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await sync.refreshMachines();
        expect(censusReads.length).toBeGreaterThan(0);
        expect.soft(censusReads).toEqual(censusReads.map(() => ({ scope: 'active', offlineBytes: 0 })));
        expect.soft(storage.getState().machines[machineId]?.daemonState).toBeNull();
        expect.soft(storage.getState().machines[neverPublishedId]).not.toHaveProperty('offlineDaemonStateOmitted');

        const { useMachinePageTarget } = await import('@/components/machines/page/useMachinePageTarget');
        selections.length = 0;
        const page = await renderScreen(createElement(function MachinePageProbe() {
            const pageTarget = useMachinePageTarget('full', { captureLastSeenOnOpen: true });
            expect(pageTarget.machine?.id).toBe(neverPublishedId);
            return null;
        }));
        try {
            await flushHookEffects();
            // The page still refreshes Last seen on open. The omitted-body path
            // must not issue a second exact read to hydrate the same Machine.
            expect.soft(selections).toEqual([[neverPublishedId]]);
        } finally {
            await page.unmount();
        }

        const { LeavingFoot } = await import('@/components/sessions/keepOrLetGo/LeavingFoot');
        const idle = new Map<number, () => void>();
        let nextIdleId = 0;
        vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
            idle.set(++nextIdleId, callback);
            return nextIdleId;
        });
        vi.stubGlobal('cancelIdleCallback', (id: number) => idle.delete(id));
        const rosterReadsBeforeHome = censusReads.length;
        selections.length = 0;
        const foot = await renderScreen(createElement(LeavingFoot));
        try {
            for (const callback of idle.values()) callback();
            await flushHookEffects();
            expect(selections).toEqual([]);
            await vi.waitFor(() => expect(foot.findByTestId('local-history-leaving-foot')).not.toBeNull());
            expect(foot.getTextContent()).toContain('Projected deadline');
            expect(foot.getTextContent()).not.toContain('Legacy deadline');
            expect(censusReads).toHaveLength(rosterReadsBeforeHome);
            expect(selections).toEqual([]);
        } finally {
            await foot.unmount();
            vi.unstubAllGlobals();
        }

        // The exact Machine still has its legacy deadline after an omitted-state revision.
        fleet[514] = { ...target, daemonStateVersion: 2 };
        await sync.refreshMachines();
        const { readMachineInventoryRowReadiness } = await import('@/sync/domains/machines/resolveServerScopedMachines');
        expect(readMachineInventoryRowReadiness(storage.getState().machines[machineId]!)).toBe('pending');
        requested.length = 0;
        selections.length = 0;
        expect(await sync.ensureMachineInventoryTarget({ serverId: home.serverId, machineId }))
            .toMatchObject({ id: machineId, daemonState: { keptDueAtMs } });
        expect(readMachineInventoryRowReadiness(storage.getState().machines[machineId]!)).toBe('available');
        expect.soft(selections).toEqual([[machineId]]);
        expect(requested.filter(path => path === '/v1/machines')).toHaveLength(0);

        await sync.refreshMachines();
        expect(storage.getState().machines[machineId]?.daemonState?.keptDueAtMs).toBe(keptDueAtMs);
        fleet[514] = { ...target, daemonStateVersion: 3,
            daemonState: encodePlainMachineStoredContent({ status: 'running', keptDueAtMs: 2345 }) };
        await sync.refreshMachines();
        expect(storage.getState().machines[machineId]).toMatchObject({ daemonState: null, daemonStateVersion: 3 });
        fleet[514] = { ...fleet[514]!, active: true, activeAt: Date.now() };
        await sync.refreshMachines();
        expect(storage.getState().machines[machineId]).toMatchObject({ active: true, daemonState: { keptDueAtMs: 2345 } });
    });

    it('keeps a fresh Account Machine wake row-scoped instead of repeating the bootstrap snapshot', async () => {
        const accountId = 'machine-wake-cost-account';
        let fleet = Array.from({ length: 137 }, (_, index) => createPlainMachineRowFixture({ id: `wake-${index}`, accountId }));
        let revision = 0;
        const requests: string[] = [];
        const rowReadEntered = createDeferred<void>();
        const releaseRowReads = createDeferred<void>();
        let holdRowReads = false;
        let socket: Socket | undefined;
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const restored = await restoreServerAccountForTest({
            serverUrl: 'https://machine-wake-cost.example.test', accountId,
            configureSocket: current => {
                socket = current;
                configureConnectedServerSocketBoundary(current);
                vi.spyOn(current, 'timeout').mockReturnValue(current);
                // The real transport ACK binds method absence to this issued
                // call; another socket cannot make this daemon support it.
                vi.spyOn(current, 'emitWithAck').mockImplementation(async event => event === 'rpc-call'
                    ? { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }
                    : { v: 1, ok: true, admittedSessionIds: [] });
            },
            request: async (input, init) => {
                const url = new URL(String(input));
                requests.push(url.pathname);
                if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (url.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (url.pathname === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (url.pathname === '/v2/cursor') return Response.json({ cursor: revision, changesFloor: 0 });
                if (url.pathname === '/v2/changes') return Response.json({ changes: Number(url.searchParams.get('after')) < revision
                    ? [{ cursor: revision, kind: 'machine', entityId: 'wake-0', changedAt: revision, hint: null }] : [], nextCursor: revision });
                if (url.pathname === '/v1/machines') return Response.json(fleet);
                if (url.pathname === '/v1/machines/read-batch') {
                    if (holdRowReads) { rowReadEntered.resolve(); await releaseRowReads.promise; }
                    return createMachineReadBatchResponseFixture(init?.body, id => fleet.find(row => row.id === id) ?? null);
                }
                if (url.pathname === '/v1/artifacts') return Response.json([]);
                if (url.pathname === '/v1/friends' || url.pathname === '/v1/friends/requests') return Response.json({ friends: [], requests: [] });
                if (url.pathname === '/v1/kv') return Response.json({ items: [] });
                return createEmptyAccountBootstrapHttpResponse(url.pathname, init);
            },
        });
        disposeHome = restored.dispose;
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await sync.refreshMachines();
        const queues = sync as unknown as { settingsSync: InvalidateSync; profileSync: InvalidateSync;
            machinesSync: InvalidateSync; sessionsSync: InvalidateSync; artifactsSync: InvalidateSync; pluginAvailabilitySync: InvalidateSync };
        await Promise.all([queues.settingsSync, queues.profileSync, queues.machinesSync, queues.sessionsSync,
            queues.artifactsSync, queues.pluginAvailabilitySync].map(queue => queue.awaitQueue()));
        expect(requests.filter(path => path === '/v2/cursor')).toHaveLength(1);
        expect(storage.getState().machines['wake-0']?.daemonStateVersion).toBe(fleet[0]!.daemonStateVersion);
        const accountSocket = socket!;
        expect(accountSocket.listenersAny().length).toBeGreaterThan(0);
        const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const untouched = storage.getState().machines['wake-136'];
        const initialRequests = [...requests];
        requests.length = 0;
        revision = 1;
        const daemonState = encodePlainMachineStoredContent({ status: 'running', pid: 42 });
        fleet = fleet.map(row => row.id === 'wake-0' ? { ...row, daemonState,
            daemonStateVersion: (row.daemonStateVersion ?? 0) + 1 } : row);
        const { UpdateContainerSchema } = await import('@happier-dev/protocol/updates');
        // A feed wake without a covering record requires the named row read.
        holdRowReads = true;
        const wake = UpdateContainerSchema.parse({ id: 'one-machine-wake', seq: 1, createdAt: 1,
            body: { t: 'account-change', changeKinds: ['machine'], entityIds: ['wake-0'] } });
        for (const listener of accountSocket.listenersAny()) listener('update', wake);
        // A cold SDK need not have dialed yet. The wake's public catch-up owner
        // is independently callable and owns the same cursor/repair decision.
        const catchUp = sync.resumeSync('changes-catch-up');
        void catchUp.catch(() => {});
        await rowReadEntered.promise;
        // The open Session's real handoff query exercises issued method absence,
        // not a synthetic independent force-scoped fresh read.
        const handoff = machineRpcWithServerScope({
            serverId: restored.serverId,
            machineId: 'wake-0',
            method: RPC_METHODS.CAPABILITIES_DESCRIBE,
            payload: {},
            timeoutMs: 2_500,
        }).then(() => 'reachable' as const, () => 'unavailable' as const);
        try { await flushHookEffects({ cycles: 20, turns: 2 }); }
        finally { releaseRowReads.resolve(); }
        expect(await handoff).toBe('unavailable');
        await catchUp;
        expect(requests.filter(path => path === '/v1/machines' || path === '/v1/machines/read-batch'),
            JSON.stringify(requests)).toHaveLength(1);
        expect(requests.filter(path => path === '/v1/machines')).toHaveLength(0);
        expect(requests.filter(path => path === '/v1/machines/read-batch')).toHaveLength(1);
        await catchUp;
        expect(storage.getState().machines['wake-0']?.daemonStateVersion).toBe(fleet[0]!.daemonStateVersion);
        expect(requests.filter(path => ['/v2/cursor', '/v2/account/settings', '/v1/account/profile', '/v1/artifacts', '/v2/sessions'].includes(path))).toEqual([]);
        expect(storage.getState().machines['wake-136']).toBe(untouched);
        expect(Object.keys(storage.getState().machines)).toHaveLength(137);
        expect(initialRequests.filter(path => path === '/v2/cursor')).toHaveLength(1);
        expect(initialRequests.indexOf('/v2/cursor')).toBeLessThan(initialRequests.indexOf('/v1/machines'));
        // A later same-Home bootstrap must replay the persisted checkpoint,
        // not replace it with a newly captured server base.
        requests.length = 0;
        await sync.switchServer(restored.credentials);
        await sync.awaitBootstrapForegroundAcquisition();
        // Settle the real switch's incumbent resume before its Home is retired;
        // no pending recovery may cross into the next cold fixture's transport.
        await sync.resumeSync('changes-catch-up');
        await Promise.all([queues.settingsSync, queues.profileSync, queues.machinesSync, queues.sessionsSync,
            queues.artifactsSync, queues.pluginAvailabilitySync].map(queue => queue.awaitQueue()));
        expect(requests.filter(path => path === '/v2/cursor')).toHaveLength(0);
    });

    it('hydrates the CLOUD10 controller across reconnect and rejects an unverified Account downgrade', async () => {
        // CLOUD10 captured IDs/version facts only;
        // all Account material and encrypted content below are synthetic.
        const fact = { id: '8af4e544-25b4-4d2a-a5e2-5cf759e40b46', installationId: '204630bf-252c-4541-b841-2413b155c606', metadataVersion: 3128, revision: 383 };
        const accountId = 'encrypted-census-account';
        let accountMode: 'plain' | 'e2ee' = 'e2ee';
        const secret = new Uint8Array(32).fill(17);
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: accountId }))}.signature`,
            secret: encodeBase64(secret, 'base64url') };
        const publisher = await Encryption.create(secret);
        const key = new Uint8Array(32).fill(29);
        const envelope = encodeBase64(await publisher.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
        const fixture = createMachineFixture({ id: fact.id, seq: 0, active: false, activeAt: Date.now(),
            daemonState: { status: 'running' }, installationId: fact.installationId,
            metadataVersion: fact.metadataVersion, operationProtocolCapabilitiesRevision: fact.revision,
            operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } });
        const codec = await publisher.openEncryption(key);
        const [metadata, daemonState] = await codec.encrypt([fixture.metadata, fixture.daemonState]);
        const row = { ...createPlainMachineRowFixture({ id: fixture.id, accountId, machine: fixture }),
            metadata: encodeBase64(metadata!, 'base64'), daemonState: encodeBase64(daemonState!, 'base64'),
            storageMode: 'e2ee' as const, dataEncryptionKey: envelope,
            keyBasis: { dataEncryptionKey: envelope, metadataVersion: fixture.metadataVersion, daemonStateVersion: fixture.daemonStateVersion },
            access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId, displayName: 'Test Account' },
                role: 'manage', resourceMode: 'e2ee', accessState: 'ready' }) };
        let socket: Socket | undefined;
        const restored = await restoreServerAccountForTest({ serverUrl: 'https://encrypted-census.example.test', accountId, credentials,
            configureSocket: current => { socket = current; configureConnectedServerSocketBoundary(current); },
            request: async (input, init) => {
                const url = new URL(String(input));
                const path = url.pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: accountMode, updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(accountMode === 'plain'
                    ? createPlainAccountEncryptionCurrentnessFixture() : createLegacyAccountEncryptionCurrentnessFixture({ secret }));
                if (path === '/v1/machines') return Response.json([
                    url.searchParams.get('daemonStateScope') === 'active' ? { ...row, daemonState: null } : row,
                ]);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === row.id ? row : null);
                return null;
            },
        });
        disposeHome = restored.dispose;
        const { sync } = await import('@/sync/sync');
        const { resolveScopedAccountEncryption } = await import('@/sync/encryption/scopedAccountEncryption');
        const resolveEncryption = () => resolveScopedAccountEncryption({ serverId: restored.serverId,
            serverUrl: 'https://encrypted-census.example.test', credentials });
        const encryption = await resolveEncryption();
        await sync.refreshMachines();
        expect(storage.getState().machines[row.id]?.daemonState).toBeNull();
        await sync.refreshMachines({ serverId: restored.serverId, machineId: row.id });
        expect(storage.getState().machines[row.id]).toMatchObject({ metadata: fixture.metadata,
            daemonState: fixture.daemonState, installationId: row.installationId, availability: { kind: 'available' } });
        expect(encryption?.getMachineEncryptionContext(row.id)?.isCurrent()).toBe(true);
        const retained = storage.getState().machines[row.id];
        socket!.disconnect(); socket!.connect();
        await sync.refreshMachines();
        expect(await resolveEncryption()).toBe(encryption);
        expect(encryption?.getMachineEncryptionContext(row.id)?.isCurrent()).toBe(true);
        expect(storage.getState().machines[row.id]).toBe(retained);
        await sync.switchServer(credentials);
        await sync.refreshMachines();
        // The new connection has its own encryption lifetime. Open the selected row in that lifetime.
        await sync.refreshMachines({ serverId: restored.serverId, machineId: row.id });
        expect(storage.getState().machines[row.id]).toMatchObject({ metadata: fixture.metadata,
            installationId: row.installationId, metadataVersion: fact.metadataVersion,
            operationProtocolCapabilitiesRevision: fact.revision,
            operationProtocolCapabilities: fixture.operationProtocolCapabilities, availability: { kind: 'available' } });
        const { isManagedControllerCandidate } = await import('@/sync/domains/machines/identity/filterVisibleMachines');
        expect(isManagedControllerCandidate(storage.getState().machines[row.id]!)).toBe(true);
        expect(storage.getState().machineListByServerId[restored.serverId]?.find(machine => machine.id === row.id))
            .toBe(storage.getState().machines[row.id]);
        const switchedEncryption = await resolveEncryption();
        const context = switchedEncryption!.getMachineEncryptionContext(row.id)!;
        expect(context.isCurrent()).toBe(true);
        const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        // An unauthenticated downgrade claim cannot retire the connected Account's active key.
        accountMode = 'plain';
        invalidateAccountEncryptionModeCache({ serverId: restored.serverId });
        const { AccountModeDowngradeUnverifiedError } = await import('@happier-dev/sync-client');
        await expect(resolveEncryption()).rejects.toBeInstanceOf(AccountModeDowngradeUnverifiedError);
        expect(context.isCurrent()).toBe(true);
    });

    it('orders held census membership and withdraws shared access on a complete current census without republishing equal rows', async () => {
        const accountId = 'census-account';
        const rows = Array.from({ length: 173 }, (_, index) => createPlainMachineRowFixture({
            id: `census-${index}`, accountId: index === 172 ? 'census-custodian' : accountId,
            machine: createMachineFixture({ id: `census-${index}`, activeAt: Date.now() }),
        }));
        let census = rows;
        let hold: ReturnType<typeof createDeferred<void>> | null = null;
        const entered = createDeferred<void>();
        const restored = await restoreServerAccountForTest({
            serverUrl: 'https://census-membership.example.test', accountId,
            request: async input => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v1/machines') {
                    const captured = census;
                    if (hold) { entered.resolve(); await hold.promise; }
                    return Response.json(captured);
                }
                return null;
            },
        });
        disposeHome = restored.dispose;
        const { sync } = await import('@/sync/sync');
        await sync.refreshMachines();
        const serverId = restored.serverId;
        const before = storage.getState();
        expect(Object.values(before.machines)).toHaveLength(173);
        let target = before.machines[rows[172]!.id]!;
        expect(target.isShared).toBe(true);
        expect(target.revokedAt).toBeNull();
        const heartbeatAt = target.activeAt + 1;
        const display = before.machineDisplayById[target.id];
        const notifications = countStoreNotifications(storage);
        const release = createDeferred<void>();
        let pending: Promise<void> | undefined;
        try {
            publishMachineContributionRegistryProjectionRefresh(serverId);
            publishMachineContributionRegistryProjectionRefresh('another-home');
            publishMachineContributionRegistryProjectionInvalidation({ serverId, machineId: target.id }, 'authority');
            storage.getState().applyMachineActivityUpdates([{ id: target.id, active: true, activeAt: heartbeatAt }], { sourceServerId: serverId });
            expect(storage.getState().machines).toBe(before.machines);
            expect(storage.getState().machineListByServerId).toBe(before.machineListByServerId);
            notifications.reset();

            // The network captured an older census before a newer Machine
            // sequence was published. That membership cannot be overwritten.
            census = rows.slice(0, 172);
            hold = release;
            pending = sync.refreshMachines();
            await entered.promise;
            storage.getState().applyMachines([{ ...target, seq: target.seq + 1 }], false, { sourceServerId: serverId });
            target = storage.getState().machines[target.id]!;
            const newer = storage.getState();
            notifications.reset();
            release.resolve(); await pending; hold = null;
            expect.soft(storage.getState().machines[target.id]).toBe(target);
            expect.soft(storage.getState().machineDisplayById[target.id]).toBe(display);
            expect.soft(storage.getState().machineListByServerId[serverId]).toHaveLength(173);
            expect.soft(storage.getState().machines).toBe(newer.machines);
            expect.soft(storage.getState().machineListByServerId).toBe(newer.machineListByServerId);
            expect.soft(notifications.read().filter(fields => fields.some(field =>
                ['machines', 'machineDisplayById', 'machineListByServerId'].includes(field)))).toHaveLength(0);
            expect.soft(readMachineActivity(target).activeAt).toBe(heartbeatAt);

            census = rows.map(row => row.id === target.id ? { ...row, seq: target.seq } : row);
            await sync.refreshMachines();
            expect(storage.getState().machines[target.id]).toBe(target);
            expect(storage.getState().machineListByServerId[serverId]).toHaveLength(173);

            // A later complete current census withdraws shared access without revocation.
            census = census.slice(0, 172);
            await sync.refreshMachines();
            expect(storage.getState().machines[target.id]).toBeUndefined();
            expect(storage.getState().machineDisplayById[target.id]).toBeUndefined();
            expect(storage.getState().machineListByServerId[serverId]).toHaveLength(172);
            expect(storage.getState().machines[rows[0]!.id]).toBe(before.machines[rows[0]!.id]);
            expect(storage.getState().machineDisplayById[rows[0]!.id]).toBe(before.machineDisplayById[rows[0]!.id]);
            notifications.reset();
            await sync.refreshMachines();
            expect(notifications.read().filter(fields => fields.some(field =>
                ['machines', 'machineDisplayById', 'machineListByServerId'].includes(field)))).toHaveLength(0);

            // includeRevoked returns an owned revoked row; revoked foreign
            // rows are omitted by the real access projection, not returned.
            const revokedId = rows[171]!.id;
            census = census.map(row => row.id === revokedId ? { ...row, revokedAt: Date.now() } : row);
            await sync.refreshMachines();
            expect(storage.getState().machines[revokedId]?.revokedAt).toBeTypeOf('number');
            expect(storage.getState().machineListByServerId[serverId]?.find(row => row.id === revokedId)?.revokedAt).toBeTypeOf('number');
            census = census.slice(0, 171);
            await sync.refreshMachines();
            expect(storage.getState().machines[revokedId]).toBeUndefined();
            expect(storage.getState().machineListByServerId[serverId]).toHaveLength(171);
            census = [];
            await sync.refreshMachines();
            expect(Object.keys(storage.getState().machines)).toHaveLength(0);
            expect(Object.keys(storage.getState().machineDisplayById)).toHaveLength(0);
            expect(storage.getState().machineListByServerId[serverId]).toEqual([]);
        } finally { release.resolve(); await pending; notifications.stop(); }
    });

    it('loads an opened Session or Project target computer without waiting for a stalled full machine list and deduplicates in-flight target reads', async () => {
        const accountId = 'opened-target-machine-account';
        const serverId = 'srv_opened_target_machine';
        const sessionMachineId = 'machine-session-1';
        const projectMachineId = 'machine-project-2';
        const now = Date.now();
        const sessionMachineRow = createPlainMachineRowFixture({
            id: sessionMachineId,
            accountId,
            machine: createMachineFixture({
                id: sessionMachineId,
                active: true,
                activeAt: now,
                metadata: createMachineMetadataFixture({ host: 'session-box.local', displayName: 'Session Box' }),
                daemonState: { status: 'running' },
            }),
        });
        const projectMachineRow = createPlainMachineRowFixture({
            id: projectMachineId,
            accountId,
            machine: createMachineFixture({
                id: projectMachineId,
                active: true,
                activeAt: now,
                metadata: createMachineMetadataFixture({ host: 'project-box.local', displayName: 'Project Box' }),
                daemonState: { status: 'running' },
            }),
        });
        const byId = new Map([[sessionMachineId, sessionMachineRow], [projectMachineId, projectMachineRow]]);
        const fullListEntered = createDeferred<void>();
        const holdFullList = createDeferred<void>();
        const holdProjectReadBatch = createDeferred<void>();
        const projectReadBatchEntered = createDeferred<void>();
        let holdProjectBatch = false;
        const readBatchCalls: string[][] = [];
        let projectRowsListCalls = 0;

        const workspace = { id: 'wr_opened_1', serverId, machineId: projectMachineId, rootPath: '/repo/opened', createdAtMs: 1 };
        const projectRowsPayload = createPlainProjectAccountRowListFixture({ workspaceRefs: [workspace] });

        const sessionId = 'sess_opened_1';
        const sessionPayload = SessionCurrentProjectionRecordV1Schema.parse({
            id: sessionId,
            seq: 1,
            createdAt: now,
            updatedAt: now,
            active: true,
            activeAt: now,
            encryptionMode: 'plain',
            metadataLayoutVersion: 0,
            metadata: JSON.stringify({
                path: '/repo/session',
                host: 'session-box.local',
                machineId: sessionMachineId,
            }),
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            dataEncryptionKey: null,
            share: null,
            responsibleAccountId: null,
            responsibleAccount: null,
            effectiveAccess: {
                v: 1,
                level: 'owner',
                sources: [{ kind: 'owner' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }),
            },
        });

        const fixture = await restoreServerAccountForTest({
            serverUrl: 'https://opened-target-machine.example.test',
            serverIdentityId: serverId,
            accountId,
            request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ version: 0, updatedAt: 1 }));
                if (path === '/v1/account/profile') return Response.json({ id: accountId });
                if (path === '/v1/account/project-rows/list') {
                    projectRowsListCalls += 1;
                    return Response.json(projectRowsPayload);
                }
                if (path === '/v1/machines') {
                    fullListEntered.resolve();
                    await holdFullList.promise;
                    return Response.json([sessionMachineRow, projectMachineRow]);
                }
                if (path === '/v1/machines/read-batch') {
                    const body = JSON.parse(String(init?.body ?? '{}')) as { machineIds?: string[] };
                    const ids = Array.isArray(body.machineIds) ? body.machineIds : [];
                    readBatchCalls.push(ids);
                    if (holdProjectBatch && ids.includes(projectMachineId)) {
                        projectReadBatchEntered.resolve();
                        await holdProjectReadBatch.promise;
                    }
                    return createMachineReadBatchResponseFixture(body, id => byId.get(id) ?? null);
                }
                if (path === `/v2/sessions/${sessionId}` || path === `/v1/sessions/${sessionId}`) {
                    return Response.json({ session: sessionPayload });
                }
                if (path === `/v1/sessions/${sessionId}/messages`) {
                    return Response.json({ messages: [], hasMore: false });
                }
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? null;
            },
        });
        disposeHome = fixture.dispose;
        const { sync } = await import('./sync');
        const { readMachineInventoryRowReadiness } = await import('@/sync/domains/machines/resolveServerScopedMachines');
        const { useAddressedWorkspaceRefResolutionById } = await import('@/components/projects/detail/useWorkspaceRefById');
        const { useMachinePresenceSummary } = await import('@/sync/domains/machines/reachability/useMachinePresenceSummary');

        let stalledFullList: Promise<void> | undefined;
        try {
            // Start a genuinely stalled full GET /v1/machines census before opening the Session or Project.
            stalledFullList = sync.refreshMachines();
            await fullListEntered.promise;

            // 1. Opened Session asks for its own single computer without waiting for GET /v1/machines.
            const hydrated = await sync.ensureSessionVisibleForMessageRoute(sessionId, {
                serverId: fixture.home.id,
                includeTurnsProjection: true,
            });
            expect(hydrated.kind).toBe('available');
            await vi.waitFor(() => {
                const machine = storage.getState().machines[sessionMachineId];
                expect(machine && readMachineInventoryRowReadiness(machine)).toBe('available');
            });
            expect(readBatchCalls).toEqual([[sessionMachineId]]);
            expect(storage.getState().machineListStatusByServerId[fixture.home.id]).not.toBe('idle');

            // 2. Concurrent ensureMachineInventoryTarget calls deduplicate to one read-batch request,
            // and settled targets perform zero further requests.
            holdProjectBatch = true;
            const firstTargetRead = sync.ensureMachineInventoryTarget({ serverId: fixture.home.id, machineId: projectMachineId });
            await projectReadBatchEntered.promise;
            const secondTargetRead = sync.ensureMachineInventoryTarget({ serverId: fixture.home.id, machineId: projectMachineId });
            holdProjectReadBatch.resolve();
            const [firstResult, secondResult] = await Promise.all([firstTargetRead, secondTargetRead]);
            expect(firstResult?.id).toBe(projectMachineId);
            expect(secondResult?.id).toBe(projectMachineId);
            expect(readBatchCalls.filter(ids => ids.includes(projectMachineId))).toHaveLength(1);
            await sync.ensureMachineInventoryTarget({ serverId: fixture.home.id, machineId: projectMachineId });
            expect(readBatchCalls.filter(ids => ids.includes(projectMachineId))).toHaveLength(1);

            // 3. Direct Project route resolution demands projectRows immediately and reads live single-machine presence
            // without waiting for GET /v1/machines to settle.
            let latestPresence: ReturnType<typeof useMachinePresenceSummary> | null = null;
            let latestResolution: ReturnType<typeof useAddressedWorkspaceRefResolutionById> | null = null;
            function OpenedProjectProbe() {
                latestResolution = useAddressedWorkspaceRefResolutionById(workspace.id, fixture.home.id);
                latestPresence = useMachinePresenceSummary(
                    latestResolution.kind === 'resolved' ? latestResolution.ref.serverId : null,
                    latestResolution.kind === 'resolved' ? latestResolution.ref.machineId : null,
                );
                return null;
            }
            const screen = await renderScreen(createElement(OpenedProjectProbe));
            try {
                await vi.waitFor(() => {
                    expect(projectRowsListCalls).toBeGreaterThanOrEqual(1);
                    expect(latestResolution?.kind).toBe('resolved');
                    expect(latestPresence?.reachability).toBe('reachable');
                    expect(latestPresence?.machineIsKnown).toBe(true);
                });
                expect(storage.getState().machineListStatusByServerId[fixture.home.id]).not.toBe('idle');
            } finally {
                await screen.unmount();
            }
        } finally {
            holdProjectReadBatch.resolve();
            holdFullList.resolve();
            await stalledFullList;
        }
    });
});

describe('A saved checkout whose computer is called while its first list is read', () => {
    // A call waits for a list that is loading. It reads the computer itself before the connection
    // is in place and after a list read failed, and then meets the next list read.
    it.each(['before the connection', 'after a failed list read'] as const)('shows that computer (call %s)', async moment => {
        const early = moment === 'before the connection';
        const accountId = `called-computer-${early ? 'early' : 'failed'}`;
        const serverIdentityId = `srv_called_computer_${early ? 'early' : 'failed'}`;
        const secret = new Uint8Array(32).fill(17);
        const credentials = { token: `e30.${btoa(JSON.stringify({ sub: accountId }))}.signature`, secret: encodeBase64(secret, 'base64url') };
        const publisher = await Encryption.create(secret);
        const createRow = async (id: string, keyByte: number) => {
            const key = new Uint8Array(32).fill(keyByte);
            const dataEncryptionKey = encodeBase64(await publisher.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }), 'base64');
            const fixture = createMachineFixture({ id, active: true, activeAt: Date.now(), daemonState: { status: 'running' } });
            const [metadata, daemonState] = await (await publisher.openEncryption(key)).encrypt([fixture.metadata, fixture.daemonState]);
            return { ...createPlainMachineRowFixture({ id, accountId, machine: fixture }),
                metadata: encodeBase64(metadata!, 'base64'), daemonState: encodeBase64(daemonState!, 'base64'),
                storageMode: 'e2ee' as const, dataEncryptionKey,
                keyBasis: { dataEncryptionKey, metadataVersion: fixture.metadataVersion, daemonStateVersion: fixture.daemonStateVersion },
                access: AccessibleMachineAccessV1Schema.parse({ custodian: { accountId, displayName: 'Test Account' },
                    role: 'manage', resourceMode: 'e2ee', accessState: 'ready' }) };
        };
        const rows = [await createRow('called', 29), await createRow('other', 30)];
        const rowAsked = createDeferred<void>();
        const listAsked = createDeferred<void>();
        const contextSelected = createDeferred<void>();
        const abort = new AbortController();
        let call: Promise<unknown> | undefined;
        const listFiles = async () => {
            const { machineRpcWithServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
            call = machineRpcWithServerScope({ serverId: serverIdentityId, machineId: 'called', method: 'daemon.filesystem.listDirectory',
                payload: { rootPath: '/repo', path: '/repo' }, signal: abort.signal }).catch(() => undefined);
        };
        let lists = 0;
        const restored = await restoreServerAccountForTest({ serverUrl: `https://${accountId}.example.test`, serverIdentityId, accountId, credentials,
            ...(early ? { activation: 'deferred' as const } : {}), configureSocket: configureConnectedServerSocketBoundary,
            request: async (input, init) => {
                const path = new URL(String(input)).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret }));
                if (path === '/v1/account/profile') return Response.json({ id: accountId });
                if (path === '/v1/machines') {
                    lists += 1;
                    if (!early && lists === 1) return new Response('{}', { status: 503 });
                    listAsked.resolve();
                    if (!early && lists === 2) void listFiles();
                    await contextSelected.promise;
                    return Response.json(rows);
                }
                if (path === '/v1/machines/read-batch') {
                    rowAsked.resolve();
                    await listAsked.promise;
                    return createMachineReadBatchResponseFixture(init?.body, id => rows.find(row => row.id === id) ?? null);
                }
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? null;
            },
        });
        disposeHome = restored.dispose;
        const { readScopedAccountEncryption } = await import('@/sync/encryption/scopedAccountEncryption');
        try {
            if (early) {
                await listFiles();
                await rowAsked.promise;
                const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
                await restoreConnectionToActiveServer(restored.credentials);
            }
            const { sync } = await import('@/sync/sync');
            void sync.refreshMachinesThrottled().catch(() => undefined);
            await listAsked.promise;
            await vi.waitFor(() => expect(readScopedAccountEncryption(restored.serverId)?.getMachineEncryptionContext('called')).toBeDefined());
            expect(storage.getState().machines.called).toBeUndefined();
            contextSelected.resolve();
            await vi.waitFor(() => expect(storage.getState().machineListStatusByServerId[restored.serverId]).toBe('idle'));

            const { useCheckoutReachability } = await import('@/components/workspaces/reachability/checkoutReachabilityModel');
            const page = await renderHook(() => useCheckoutReachability({ serverId: restored.serverId, machineId: 'called', savedCheckout: true }));
            try {
                expect(page.getCurrent()).toMatchObject({ gone: false, unreachable: false, runtime: { status: 'online' } });
            } finally { await page.unmount(); }
        } finally {
            contextSelected.resolve(); abort.abort();
            await call;
        }
    });
});
