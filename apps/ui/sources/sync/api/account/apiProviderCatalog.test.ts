import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { act } from 'react-test-renderer';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { getStorage } from '@/sync/domains/state/storage';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { resolveAccountProviderBearer } from '@/providers/connection/resolveAccountProviderBearer';
import { useProviderSettings } from '@/providers/hooks/useProviderSettings';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { invalidateAccountEncryptionModeCache } from './apiAccountEncryptionMode';
import { disconnectActiveServerConnection, restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    ProviderConnectionsCatalogV1Schema, ProviderConnectionsRowMutationV1Schema, sealProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import type { ProviderConnectionImportIntentV1 } from '@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1';
import { readProviderCatalog, readProviderCatalogInContext, writeProviderCatalog, writeProviderCatalogInContext } from './apiProviderCatalog';
import { applyProviderCatalogSnapshot, getProviderCatalogSnapshot, resetProviderCatalogSnapshotsForTests } from '@/sync/store/settings/providerCatalogSnapshot';
import { refreshProviderCatalog, resetProviderCatalogEngineForTests } from '@/sync/engine/settings/providerCatalogEngine';

installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
afterEach(async () => {
    standardCleanup();
    resetProviderCatalogEngineForTests();
    resetProviderCatalogSnapshotsForTests();
    await disconnectActiveServerConnection();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
});
describe('Provider catalog captured Account HTTP', () => {
    it('publishes the shared Provider row when Voice cancels during its read', async () => {
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        const caller = new AbortController();
        let gets = 0;
        const accountId = 'voice-provider-row-account';
        const fixture = await createPlainArtifactHomeFixture('https://voice-provider-row.example.test', {
            accountId,
            handleRequest: async (path, init) => {
                if (path !== PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return null;
                gets++;
                const pending = createDeferred<void>(init?.signal);
                void release.promise.then(() => pending.resolve());
                started.resolve();
                await pending.promise;
                return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } });
            },
        });
        const scope = { serverId: fixture.home.id, accountId };
        const voice = resolveAccountProviderBearer({ scope, connectionId: 'pc_voice', protocol: 'openai', signal: caller.signal });
        void voice.catch(() => undefined);
        let providers: Promise<void> | undefined;
        try {
            expect(await Promise.race([started.promise.then(() => 'reading'), voice])).toBe('reading');
            providers = refreshProviderCatalog(scope);
            await act(async () => {});
            caller.abort();
            release.resolve();
            await Promise.allSettled([voice, providers]);
            expect(getProviderCatalogSnapshot(scope)?.catalog).toMatchObject({ status: 'ready', revision: 1 });
            expect(gets).toBe(1);
        } finally {
            release.resolve();
            await Promise.allSettled([voice, providers]);
            await fixture.dispose();
        }
    });

    it('consumes an explicit connection import through the same captured row HTTP owner without writing a Settings mirror', async () => {
        const accountId = 'account-provider-explicit-import';
        const candidate = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_import', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                role: 'named', displayName: 'Imported connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        }).connections[0]!;
        let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
        let revision = 1;
        let rowWrites = 0;
        let settingsWrites = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                if (init?.method === 'POST') settingsWrites += 1;
                return Response.json({ version: 7, content: { t: 'plain', v: {} } });
            }
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
            if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    const mutation = ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    expect(mutation.expectedRevision).toBe(revision);
                    expect(mutation.referencedSavedSecretIds).toEqual([]);
                    expect(mutation.savedSecretRevisions).toEqual([]);
                    expect(mutation.content?.t).toBe('plain');
                    if (mutation.content?.t === 'plain') catalog = mutation.content.v;
                    rowWrites += 1;
                    revision += 1;
                    return Response.json({ status: 'updated', revision, cursor: revision });
                }
                if (rowWrites > 0) throw new Error('Reads unavailable after acknowledged import');
                return Response.json({ status: 'present', revision, content: { t: 'plain', v: catalog } });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        await disconnectActiveServerConnection();
        const home = await upsertAndActivateServer({ serverUrl: 'https://provider-explicit-import.example.test', name: 'Provider explicit import' });
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
        await restoreConnectionToActiveServer(credentials);
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const context = await captureLazyActionAccountContext(home.id);
        try {
            const scope = { serverId: context.serverId, accountId: context.accountId };
            const importConnection: ProviderConnectionImportIntentV1 = { candidate: { connection: candidate },
                isCurrent: context.accountLifetime.isCurrent,
                commitCatalog: async input => {
                    const receipt = await writeProviderCatalogInContext(context, input);
                    return receipt.status === 'updated' ? { status: 'applied', revision: receipt.revision } : { status: 'refused', reason: receipt.status };
                },
            };
            // The same scoped snapshot publication used by mounted readers must receive
            // the opened winner, not only the pre-import destination row.
            const publication = { importConnection, onCryptoAdmission: () => {},
                onReady: (snapshot: Parameters<typeof applyProviderCatalogSnapshot>[1], isCurrent: () => boolean) =>
                    applyProviderCatalogSnapshot(scope, snapshot, isCurrent()),
            };
            const result = await readProviderCatalogInContext(context, undefined, publication);
            expect(catalog.connections).toEqual([candidate]);
            expect(result).toMatchObject({ status: 'applied', connectionId: candidate.id,
                catalog: { status: 'ready', revision: 2, catalog: { connections: [candidate], accountGrants: [] } } });
            expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', revision: 2,
                data: { connections: [candidate], accountGrants: [] } });
            expect(rowWrites).toBe(1);
            expect(settingsWrites).toBe(0);
        } finally { context.dispose(); }
    });
    it.each(['legacy', 'dataKey'] as const)('preserves %s E2EE catalog continuity and withdraws it when Account material is lost', async type => {
        const accountId = `account-provider-key-withdrawal-${type}`;
        const secret = new Uint8Array(32).fill(11);
        const { publicKey, secretKey: machineKey } = tweetnacl.box.keyPair.fromSecretKey(secret);
        const material = type === 'legacy' ? { type, secret } : { type, machineKey };
        const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material,
                ...(type === 'dataKey' ? { dataKeyPublicKey: publicKey } : {}),
            }).contentPublicKeyFingerprint,
        );
        const cipher = type === 'legacy'
            ? await Encryption.create(secret)
            : await Encryption.createFromContentKeyPair({ publicKey, machineKey });
        const settingsContent = { t: 'encrypted', c: await cipher.encryptRaw({}) };
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_private', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                role: 'named', displayName: 'Encrypted Account provider', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const rowContent = sealProviderConnectionsContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode: 'e2ee', material,
            catalog, randomBytes: length => new Uint8Array(length).fill(7) });
        let rowReads = 0;
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption/currentness') return Response.json({
                mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-fingerprint', contentKeyFingerprint: fingerprint,
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' },
            });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v2/account/settings') return Response.json({ version: 7, content: settingsContent });
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
            if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
                expect(init?.method).not.toBe('POST');
                rowReads += 1;
                return Response.json({ status: 'present', revision: 1, content: rowContent });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        await disconnectActiveServerConnection();
        const home = await upsertAndActivateServer({
            serverUrl: `https://provider-${type.toLowerCase()}-key-withdrawal.example.test`, name: 'Provider key withdrawal',
        });
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const credentials = type === 'legacy' ? { token, secret: encodeBase64(secret, 'base64url') } : {
            token, encryption: { publicKey: encodeBase64(publicKey, 'base64'), machineKey: encodeBase64(machineKey, 'base64') },
        };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
        await restoreConnectionToActiveServer(credentials);
        const scope = { serverId: home.id, accountId };
        await refreshProviderCatalog(scope);
        expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', revision: 1, data: catalog });
        let admittedReads = rowReads;
        // The incumbent mode cache also invalidates on ordinary preference/self-change refresh.
        invalidateAccountEncryptionModeCache();
        expect(getProviderCatalogSnapshot(scope)?.data).not.toBeNull();
        await refreshProviderCatalog(scope);
        admittedReads = rowReads;
        const beforeWithdrawal = await renderHook(() => useProviderSettings(scope));
        // A finite read has no wake observer. The first mounted reader therefore
        // revalidates through the real loader while retaining its admitted display data.
        expect(beforeWithdrawal.getCurrent().connections).toEqual(catalog.connections);
        await act(async () => { await refreshProviderCatalog(scope); });
        admittedReads = rowReads;
        await beforeWithdrawal.unmount();
        expect(rowReads).toBe(admittedReads);
        // Equal Account ids on another Home do not grant or withdraw this Home's keys.
        const otherHome = await upsertServerProfile({ serverUrl: 'https://provider-other-key.example.test', name: 'Other Provider keys' });
        await TokenStorage.setCredentialsForServerUrl(otherHome.serverUrl, { serverId: otherHome.id }, { token });
        expect(getProviderCatalogSnapshot(scope)?.data?.connections).toEqual(catalog.connections);
        expect(rowReads).toBe(admittedReads);
        const alternateCredentials = { token, secret: encodeBase64(new Uint8Array(32).fill(22), 'base64url') };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, alternateCredentials);
        expect(getProviderCatalogSnapshot(scope)).toMatchObject({ stale: true, data: null });
        expect(rowReads).toBe(admittedReads);
        // Only a fresh admitted read with the original key can disclose that row again.
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
        const restoredReader = await renderHook(() => useProviderSettings(scope));
        await act(async () => { await refreshProviderCatalog(scope); });
        expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', data: catalog });
        expect(restoredReader.getCurrent().connections).toEqual(catalog.connections);
        await restoredReader.unmount();
        admittedReads = rowReads;
        // Same Account, same persisted E2EE mode, but device credentials no longer hold its key.
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token });
        // A returning screen reads the admitted snapshot during render, before its observation
        // effect can revalidate it. That first display must not borrow the withdrawn E2EE key.
        let initialConnectionIds: readonly string[] | undefined;
        const returningReader = await renderHook(() => {
            const settings = useProviderSettings(scope);
            initialConnectionIds ??= settings.connections.map(connection => connection.id);
            return settings;
        });
        expect(initialConnectionIds).toEqual([]);
        expect(returningReader.getCurrent().connections).toEqual([]);
        expect(getProviderCatalogSnapshot(scope)).toMatchObject({ stale: true, data: null });
        expect(rowReads).toBe(admittedReads);
        await returningReader.unmount();
    });
    it('writes a keyless secret-free catalog only on its first edit and never replays an ambiguous write', async () => {
        const accountId = 'account-provider-row';
        let revision = 0;
        let absent = true;
        let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
        let settingsWrites = 0;
        let unknownOutcome = false;
        let rowWrites = 0;
        let settingsReads = 0;
        let readStatus = 200;
        // HTTP alone is substituted; Account admission, keys, lifetime and snapshot lifecycle stay real.
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }));
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                if (init?.method === 'POST') settingsWrites += 1;
                else settingsReads += 1;
                return Response.json({ version: 7, content: { t: 'plain', v: {} } });
            }
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
            if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    rowWrites += 1;
                    const mutation = ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    if (mutation.expectedRevision !== (absent ? 'absent' : revision)) return Response.json({ status: 'conflict', revision });
                    if (absent) expect(mutation.sourceSettingsVersion).toBe(7);
                    expect(mutation.content?.t).toBe('plain');
                    if (mutation.content?.t === 'plain') catalog = mutation.content.v;
                    revision += 1;
                    absent = false;
                    if (unknownOutcome) throw new TypeError('network disconnected after commit');
                    return Response.json({ status: 'updated', revision, cursor: revision });
                }
                if (readStatus !== 200) return Response.json({ error: 'invalid_token' }, { status: readStatus });
                if (absent) return Response.json({ status: 'absent' });
                return Response.json({ status: 'present', revision, content: { t: 'plain', v: catalog } });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        await disconnectActiveServerConnection();
        const home = await upsertAndActivateServer({ serverUrl: 'https://provider-row-home.example.test', name: 'Provider row' });
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
        await restoreConnectionToActiveServer(credentials);
        const scope = { serverId: home.id, accountId };
        getStorage().setState({ profileScope: scope, settingsScope: scope });
        await vi.waitFor(() => expect(getStorage().getState().settingsVersion).toBe(7));
        const readsBeforeOpening = settingsReads;
        const initial = await readProviderCatalog(scope);
        expect(initial).toMatchObject({ status: 'ready', revision: 'absent' });
        expect(rowWrites).toBe(0);
        expect(settingsReads - readsBeforeOpening).toBe(0);
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createUiProviderActionExecuteV1 } = await import('@/sync/ops/actions/providerActionDeps');
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const template = normalizeCustomProviderTemplateV1({
                name: 'First custom provider', protocol: 'openai-chat', baseUrl: 'https://models.example.test/v1', catalog: 'manual',
            });
            const request = parseProviderActionRequestV1('providers.connections.create_custom', {
                action: 'createCustom', connectionId: 'pc_first', template, savedSecretId: null, enable: false,
            });
            await expect(createUiProviderActionExecuteV1(account)(request, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            })).resolves.toMatchObject({ ok: true });
        } finally { account.dispose(); }
        expect(rowWrites).toBe(1);
        expect(catalog.connections).toMatchObject([{ id: 'pc_first' }]);
        expect(getProviderCatalogSnapshot(scope)).toMatchObject({ revision: 1, data: catalog });
        await refreshProviderCatalog(scope);
        expect(getProviderCatalogSnapshot(scope)).toMatchObject({ status: 'ready', revision: 1 });
        expect(getStorage().getState().settingsVersion).toBe(7);
        expect(settingsWrites).toBe(0);
        const writeAccount = await captureLazyActionAccountContext(home.id);
        const previousEndpointStatus = getStorage().getState().endpointStatus;
        try {
            await expect(writeProviderCatalogInContext({ ...writeAccount, request: (path, init, options) => {
                if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && init?.method === 'POST') {
                    getStorage().setState({ endpointStatus: 'offline' });
                }
                return writeAccount.request(path, init, options);
            } }, { catalog, expectedRevision: 1 })).rejects.toMatchObject({ code: 'endpoint_offline', message: 'server_unreachable' });
            expect(rowWrites).toBe(1);
        } finally {
            getStorage().setState({ endpointStatus: previousEndpointStatus });
            writeAccount.dispose();
        }
        unknownOutcome = true;
        await expect(writeProviderCatalog(scope, { catalog, expectedRevision: 1 })).rejects.toMatchObject({ code: 'outcome_unknown' });
        expect(rowWrites).toBe(2);
        expect(await readProviderCatalog(scope)).toMatchObject({ status: 'ready', revision: 2 });
        readStatus = 401;
        expect(await readProviderCatalog(scope)).toMatchObject({ status: 'unavailable', reason: 'unauthorized' });
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toBeNull();
    });
    // HTTP alone is substituted; Sync's settings owner, admission, lifetime and the catalog owner stay real.
    async function startProviderCatalogAccount(name: string, initial: Readonly<{ raw: Record<string, unknown>; row: 'absent' | 'present' }>) {
        const accountId = `account-provider-${name}`;
        let raw = initial.raw;
        let settingsVersion = 7;
        let absent = initial.row === 'absent';
        let revision = absent ? 0 : 1;
        let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
        const counts = { settingsGets: 0, settingsWrites: 0, currentnessGets: 0, historyGets: 0, rowWrites: 0 };
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            const method = init?.method ?? 'GET';
            if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption/currentness') {
                counts.currentnessGets += 1;
                return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion }));
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v2/account/settings') {
                if (method === 'POST') {
                    counts.settingsWrites += 1;
                    const body = JSON.parse(String(init?.body)) as { expectedVersion: number; content: { t: 'plain'; v: Record<string, unknown> } };
                    if (body.expectedVersion !== settingsVersion) return Response.json({ success: false, error: 'version-mismatch', currentVersion: settingsVersion });
                    raw = body.content.v;
                    settingsVersion += 1;
                    return Response.json({ success: true, version: settingsVersion });
                }
                counts.settingsGets += 1;
                return Response.json({ version: settingsVersion, content: { t: 'plain', v: raw } });
            }
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v2/account/settings/history') {
                counts.historyGets += 1;
                return Response.json({ snapshots: [] });
            }
            if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) {
                if (method === 'POST') {
                    counts.rowWrites += 1;
                    const mutation = ProviderConnectionsRowMutationV1Schema.parse(JSON.parse(String(init?.body)));
                    if (mutation.expectedRevision !== (absent ? 'absent' : revision)) return Response.json({ status: 'conflict', revision });
                    if (mutation.content?.t === 'plain') catalog = mutation.content.v;
                    revision += 1;
                    absent = false;
                    return Response.json({ status: 'updated', revision, cursor: revision });
                }
                if (absent) return Response.json({ status: 'absent' });
                return Response.json({ status: 'present', revision, content: { t: 'plain', v: catalog } });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        await disconnectActiveServerConnection();
        const home = await upsertAndActivateServer({ serverUrl: `https://provider-${name}.example.test`, name: `Provider ${name}` });
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature` };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
        await restoreConnectionToActiveServer(credentials);
        const scope = { serverId: home.id, accountId };
        getStorage().setState({ profileScope: scope, settingsScope: scope });
        // Sync's own settings pass has already fetched this Account's raw document.
        await vi.waitFor(() => expect(getStorage().getState().settingsVersion).toBe(7));
        const reset = () => { for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] = 0; };
        return { scope, counts, reset, readRaw: () => raw, readCatalog: () => catalog };
    }
    it('loads an already-migrated catalog without rereading the finished legacy source, its history or extra currentness', async () => {
        const account = await startProviderCatalogAccount('migrated', { raw: {}, row: 'present' });
        account.reset();
        expect(await readProviderCatalog(account.scope)).toMatchObject({ status: 'ready', revision: 1 });
        expect({ settingsGets: account.counts.settingsGets, historyGets: account.counts.historyGets,
            currentnessGets: account.counts.currentnessGets, settingsWrites: account.counts.settingsWrites })
            .toEqual({ settingsGets: 0, historyGets: 0, currentnessGets: 1, settingsWrites: 0 });
    });
    it.each(['absent', 'present'] as const)('still transfers and retires a 0.2 providerSettingsV1 source on an upgraded install (row %s)', async row => {
        const legacy = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [{ v: 1 as const, id: 'pc_legacy',
            source: { kind: 'contribution' as const, contributionKey: 'happier.provider.deepseek/deepseek' }, role: 'named' as const,
            displayName: 'Legacy connection', displayNameMode: 'custom' as const, revision: 1, createdAt: 1, updatedAt: 1 }] };
        const account = await startProviderCatalogAccount(`legacy-${row}`, { raw: { providerSettingsV1: legacy }, row });
        account.reset();
        if (row === 'absent') {
            vi.stubGlobal('document', { documentElement: { classList: { contains: () => true, remove: () => {} } } });
            const { finishLaunchCurtain } = await import('@/boot/launchCurtain');
            type Snapshot = Awaited<ReturnType<typeof readProviderCatalog>>;
            let onReady!: (catalog: Snapshot) => void;
            const projection = new Promise<Snapshot>(resolve => { onReady = resolve; });
            const read = readProviderCatalog(account.scope, undefined, undefined, { onReady });
            try {
                const catalog = await Promise.race([projection, read]);
                expect(account.counts.rowWrites + account.counts.settingsWrites).toBe(0);
                expect(catalog).toMatchObject({ status: 'partial', revision: 'absent', catalog: {
                    connections: [{ id: 'pc_legacy', displayName: 'Legacy connection' }],
                } });
            } finally {
                finishLaunchCurtain();
                vi.unstubAllGlobals();
                await read;
            }
            expect(await read).toMatchObject({ status: 'ready' });
        } else {
            expect(await readProviderCatalog(account.scope)).toMatchObject({ status: 'ready' });
        }
        expect(account.counts.settingsGets).toBeGreaterThan(0);
        expect(account.counts.rowWrites).toBe(row === 'absent' ? 1 : 0);
        if (row === 'absent') expect(account.readCatalog().connections.map(connection => connection.id)).toEqual(['pc_legacy']);
        expect(Object.hasOwn(account.readRaw(), 'providerSettingsV1')).toBe(false);
        expect(account.counts.historyGets).toBeGreaterThan(0);
        // The retired source is now proven absent by Sync's own acknowledged document.
        account.reset();
        expect(await readProviderCatalog(account.scope)).toMatchObject({ status: 'ready' });
        expect({ settingsGets: account.counts.settingsGets, historyGets: account.counts.historyGets }).toEqual({ settingsGets: 0, historyGets: 0 });
    });
});
