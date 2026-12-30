import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SettingsChange } from '@happier-dev/plugin-sdk/settings';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

installDisconnectedServerSocketBoundary();
// Load the real Sync/Settings graph after its network boundary is installed,
// before the test's observable-operation deadline begins.
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
const { createUiAccountActionSettingsService } = await import('./accountActionSettings');
const { publishActiveScopedPluginSettingsChanges } = await import('./scopedPluginSettingsChangeWatch');

describe('Account plugin Settings HTTP issue admission', () => {
    it('uses the newly activated Home policy when sealing a rollout-ready Account record', async () => {
        const bridge = await loadSyncSingletonForTests();
        const secret = new Uint8Array(32).fill(7);
        const contentRoot = deriveAccountContentRootV2(secret);
        const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
        let activated = false;
        let ciphertext: string | null = null;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://plugin-settings-current.test', serverIdentityId: 'srv_settings_current', accountId: 'account-a',
            credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-a' })).toString('base64url')}.signature`,
                secret: Buffer.from(secret).toString('base64url') },
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') {
                    return Response.json({ ...currentness, accountScopedWriteV2At: activated ? 12 : null });
                }
                if (path !== '/v1/account/plugin-settings/acme.settings') return null;
                if (init?.method === 'POST') {
                    ciphertext = JSON.parse(String(init.body)).content.c;
                    return Response.json({ status: 'updated', revision: 1 });
                }
                if (ciphertext) return Response.json({ status: 'present', revision: 1, content: { t: 'encrypted', c: ciphertext } });
                activated = true;
                return Response.json({ status: 'absent' });
            },
        });
        onTestFinished(async () => { await connection.dispose(); bridge.dispose(); });
        const { scopedPluginSettingsStorageAdapterForTests: adapter } = await import('./scopedPluginSettingsRuntime');
        const settings = { pluginId: 'acme.settings', scope: { kind: 'account' },
            target: { kind: 'account', serverIdentityId: 'srv_settings_current' }, fields: [{ key: 'endpoint', redacted: false }] } as const;
        await expect(adapter.write({ ...settings, fieldId: 'endpoint', mutation: { kind: 'set', value: 'https://endpoint.test' },
            expectedRevision: { kind: 'account', value: 'absent' }, isCurrent: () => true })).resolves.toMatchObject({ status: 'ready' });
        if (!ciphertext) throw new Error('Expected the composed plugin settings write');
        const opened = openAccountScopedBlobCiphertext({ kind: 'plugin_declarative_settings', material: { type: 'contentRoot', contentRoot }, ciphertext });
        expect(opened).toMatchObject({ format: 'account_scoped_v2', value: { v: 1, values: { endpoint: 'https://endpoint.test' } } });
        await expect(adapter.read(settings)).resolves.toMatchObject({
            status: 'ready', snapshot: { values: { endpoint: 'https://endpoint.test' } },
        });
    });

    it('observes only changed portable Account setting ids through the real scoped record and retires its watch', async () => {
        const bridge = await loadSyncSingletonForTests();
        let revision = 1;
        let values = { limit: 5, other: 'before' };
        let reads = 0;
        let modeReads = 0;
        let currentnessReads = 0;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://portable-settings.test', serverIdentityId: 'srv_portable_settings', accountId: 'account-a',
            configureSocket: configureConnectedServerSocketBoundary,
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') {
                    modeReads += 1;
                    return Response.json({ mode: 'plain', updatedAt: 1 });
                }
                if (path === '/v1/account/encryption/currentness') {
                    currentnessReads += 1;
                    return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                }
                if (path === '/v1/account/plugin-settings/acme.settings') {
                    reads += 1;
                    return Response.json({ status: 'present', revision, content: { t: 'plain', v: { v: 1, values } } });
                }
                return null;
            },
        });
        onTestFinished(async () => { clearPluginAccountAvailabilityProjection(); await connection.dispose(); bridge.dispose(); });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the real active Account lifetime');
        const declaration = ingestPluginManifestV2({ schemaVersion: 2, id: 'acme.settings', version: '1.0.0',
            displayName: 'Settings reader', runtime: { apiVersion: 1 }, contributes: { settings: [{
                id: 'preferences', version: 1, title: 'Preferences', target: { kind: 'plugin' }, scope: 'account',
                fields: [{ id: 'limit', title: 'Limit', schema: { type: 'integer' }, default: 3 },
                    { id: 'other', title: 'Other', schema: { type: 'string' }, default: 'default' }],
                presentation: { sections: [], subagentSections: [] },
            }] } });
        if (!declaration.ok) throw new Error(JSON.stringify(declaration.diagnostics));
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: { availabilityCursor: 1,
            materializations: [], snapshots: [], intentReads: [{ pluginId: declaration.manifest.id, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
                intent: { pluginId: declaration.manifest.id, desiredVersion: '1.0.0', enabled: true,
                    offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
                release: { ref: { pluginId: declaration.manifest.id, version: '1.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                    normalizedManifest: declaration.manifest, collectionContracts: [], uiSlots: [],
                    packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
            } }] } });
        const { sync } = await import('@/sync/sync');
        // The Home's socket connects after the Account is applied.
        const binding = await vi.waitFor(() => {
            const current = sync.getAccountEncryptionObservationBinding(connection.credentials);
            expect(current).not.toBeNull();
            return current;
        });
        await binding!.read();
        const beforeSettings = modeReads + currentnessReads;
        const controller = new AbortController();
        const settings = createUiAccountActionSettingsService({ pluginId: declaration.manifest.id,
            accountLifetime: lifetime, signal: controller.signal, isCurrent: () => lifetime.isCurrent(),
        }).forScope({ kind: 'account' });
        const changes: SettingsChange[] = [];
        let onChange = createDeferred<SettingsChange>();
        const watch = settings.watch(change => { changes.push(change); onChange.resolve(change); });
        const publish = () => publishActiveScopedPluginSettingsChanges([{ cursor: revision, kind: 'pluginDomain',
            entityId: 'pluginDomain/acme.settings/settings', changedAt: revision,
            hint: { pluginDomain: 'settings', pluginId: 'acme.settings', scope: 'account', revision } }]);
        try {
            await expect(settings.snapshot()).resolves.toMatchObject({ revision: '1', values });
            await flushHookEffects();
            revision = 2;
            values = { ...values, other: 'after' };
            publish();
            await expect(onChange.promise).resolves.toMatchObject({ changedIds: ['other'], values });
            onChange = createDeferred<SettingsChange>();
            // Repeated level-triggered hints do not invent a field change.
            publish();
            await flushHookEffects();
            expect(changes.map(change => change.changedIds)).toEqual([['other']]);
            revision = 3;
            values = { ...values, limit: 9 };
            publish();
            await expect(onChange.promise).resolves.toMatchObject({ changedIds: ['limit'], values });
            await flushHookEffects();
            expect(changes.map(change => change.changedIds)).toEqual([['other'], ['limit']]);
            controller.abort();
            expect(modeReads + currentnessReads - beforeSettings).toBe(0);
            const beforeRetirement = reads;
            revision = 4;
            publish();
            expect(reads).toBe(beforeRetirement);
        } finally {
            controller.abort(); watch.dispose();
        }
    });

    it.each(['field-retired', 'account-retired', 'current'] as const)(
        'checks the existing intent after encryption preparation: %s', async disposition => {
            const bridge = await loadSyncSingletonForTests();
            const mode = createDeferred<void>();
            const preparingWrite = createDeferred<void>();
            const posts: unknown[] = [];
            let recordRead = false;
            let intentCurrent = true;
            const connection = await restoreServerAccountForTest({
                serverUrl: 'https://plugin-settings-issue.test', serverIdentityId: 'srv_settings_issue', accountId: 'account-a',
                request: async (url, init) => {
                    const path = new URL(String(url)).pathname;
                    if (path === '/v1/account/encryption' || path === '/v1/account/encryption/currentness') {
                        if (recordRead) { preparingWrite.resolve(); await mode.promise; }
                        return Response.json(path === '/v1/account/encryption/currentness'
                            ? createPlainAccountEncryptionCurrentnessFixture() : { mode: 'plain', updatedAt: 1 });
                    }
                    if (path === '/v1/account/plugin-settings/acme.settings') {
                        if (init?.method === 'POST') {
                            posts.push(JSON.parse(String(init.body)));
                            return Response.json({ status: 'updated', revision: 1 });
                        }
                        recordRead = true;
                        return Response.json({ status: 'absent' });
                    }
                    return null;
                },
            });
            try {
                const { scopedPluginSettingsStorageAdapterForTests: scopedPluginSettingsAdapter } = await import('./scopedPluginSettingsRuntime');
                const write = scopedPluginSettingsAdapter.write({
                    pluginId: 'acme.settings', scope: { kind: 'account' },
                    target: { kind: 'account', serverIdentityId: 'srv_settings_issue' },
                    fields: [{ key: 'endpoint', redacted: false }], fieldId: 'endpoint',
                    mutation: { kind: 'set', value: 'https://endpoint.test' },
                    expectedRevision: { kind: 'account', value: 'absent' }, isCurrent: () => intentCurrent,
                });
                await preparingWrite.promise;
                if (disposition === 'field-retired') intentCurrent = false;
                if (disposition === 'account-retired') {
                    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
                    await disconnectActiveServerConnection();
                }
                mode.resolve();
                const result = await write;
                if (disposition === 'current') {
                    expect(result.status).toBe('ready');
                    expect(posts).toEqual([{ expectedRevision: 'absent', content: {
                        t: 'plain', v: { v: 1, values: { endpoint: 'https://endpoint.test' } },
                    } }]);
                } else {
                    expect(posts).toEqual([]);
                    expect(result).toEqual({ status: 'unavailable', reason: 'transport' });
                }
            } finally { mode.resolve(); await connection.dispose(); bridge.dispose(); }
        },
    );

    it('never writes plaintext plugin Account settings on a Home-reported plain while this device holds active keys', async () => {
        const bridge = await loadSyncSingletonForTests();
        const posts: unknown[] = [];
        const secret = new Uint8Array(32).fill(7);
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'account-a' })).toString('base64url')}.signature`;
        // The device starts healthy on its E2EE Account; the Home then reports plain.
        let hostile = false;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://plugin-settings-downgrade.test', serverIdentityId: 'srv_settings_downgrade', accountId: 'account-a',
            credentials: { token, secret: Buffer.from(secret).toString('base64url') },
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption') return Response.json({ mode: hostile ? 'plain' : 'e2ee', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(hostile
                    ? createPlainAccountEncryptionCurrentnessFixture() : createLegacyAccountEncryptionCurrentnessFixture({ secret }));
                if (path === '/v1/account/plugin-settings/acme.settings') {
                    if (init?.method === 'POST') {
                        posts.push(JSON.parse(String(init.body)));
                        return Response.json({ status: 'updated', revision: 1 });
                    }
                    return Response.json({ status: 'absent' });
                }
                return null;
            },
        });
        try {
            const { scopedPluginSettingsStorageAdapterForTests: scopedPluginSettingsAdapter } = await import('./scopedPluginSettingsRuntime');
            hostile = true;
            const result = await scopedPluginSettingsAdapter.write({
                pluginId: 'acme.settings', scope: { kind: 'account' },
                target: { kind: 'account', serverIdentityId: 'srv_settings_downgrade' },
                fields: [{ key: 'endpoint', redacted: false }], fieldId: 'endpoint',
                mutation: { kind: 'set', value: 'https://endpoint.test' },
                expectedRevision: { kind: 'account', value: 'absent' }, isCurrent: () => true,
            });
            expect(posts).toEqual([]);
            expect(result.status).toBe('unavailable');
        } finally { await connection.dispose(); bridge.dispose(); }
    });

    it('opens the retained GIF provider setting with the Discussion Account after another Home takes focus', async () => {
        await loadSyncSingletonForTests();
        const { KLIPY_PLUGIN_ID } = await import('@/components/plugins/mediaSources/resolvePluginMediaSources');
        const { usePluginMediaSourceReadiness } = await import('@/components/plugins/mediaSources/usePluginMediaSourceReadiness');
        const { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
        const { PluginMediaSourceContributionV1Schema, pluginMediaSourcePresentationId } = await import('@happier-dev/protocol/plugins/contributions/media-source');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { applyAccountSettingsSavedSecretMutation } = await import('@happier-dev/protocol/account/settings/savedSecretMutationOwner');
        const { formatSharedSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
        const writerUrl = 'https://linked-gif-writer.test';
        const reads: { origin: string; writerCredential: boolean }[] = [];
        let revision = 1;
        const boundSettings = applyAccountSettingsSavedSecretMutation({}, {
            kind: 'bindPluginSecret', target: { pluginId: KLIPY_PLUGIN_ID, localId: 'app-key' },
            secretId: formatSharedSavedSecretRefV1('discussion-account-fixture'), expectedSecretId: null, expectedSecretUpdatedAt: null,
        }).settings;
        let writerSettings = boundSettings;
        const readMode = (pathname: string) => {
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            return null;
        };
        const original = await restoreServerAccountForTest({
            serverUrl: writerUrl,
            serverIdentityId: 'srv_linked_gif_writer',
            accountId: 'gif-writer',
            request: async url => readMode(new URL(String(url)).pathname),
        });
        const writer = await resolveServerCredentialAccountScope(original.serverId);
        if (writer.kind !== 'bound') throw new Error('Expected the signed Discussion Account');
        const accountLifetime = captureServerCredentialAccountScopeLifetime(writer);
        const { serverId } = accountLifetime.scope;
        const focused = await restoreServerAccountForTest({
            serverUrl: 'https://linked-gif-focused.test',
            serverIdentityId: 'srv_linked_gif_focused',
            accountId: 'gif-focused',
            activation: 'switch',
            additionalRequestOrigins: [writerUrl],
            request: async (url, init) => {
                const { origin, pathname } = new URL(String(url));
                if (pathname !== '/v2/account/settings') return readMode(pathname);
                if (origin !== writerUrl) return Response.json({ version: 1, content: { t: 'plain', v: boundSettings } });
                const writerCredential = new Headers(init?.headers).get('authorization') === `Bearer ${original.credentials.token}`;
                reads.push({ origin, writerCredential });
                if (!writerCredential) return new Response(null, { status: 401 });
                return Response.json({ version: revision, content: { t: 'plain', v: writerSettings } });
            },
        });
        onTestFinished(async () => {
            deleteServerFeaturesSnapshot({ serverId });
            try { await focused.dispose(); }
            finally { await original.dispose(); }
        });
        expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: focused.serverId, accountId: 'gif-focused' });
        expect(accountLifetime.scope.accountId).toBe('gif-writer');
        expect(accountLifetime.isCurrent()).toBe(true);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            happierCloud: { builtInContentServices: { enabled: true } },
        } }) } });
        const id = pluginMediaSourcePresentationId(KLIPY_PLUGIN_ID, 'media');
        const sources = { [id]: { id, pluginId: KLIPY_PLUGIN_ID, contributionKind: 'mediaSource',
            mediaSource: PluginMediaSourceContributionV1Schema.parse({ id: 'media', kinds: ['gif'], search: 'search', acquire: 'acquire' }) } } as const;
        const host = { accountLifetime, readProjection: () => null };
        reads.length = 0;
        const hook = await renderHook(() => usePluginMediaSourceReadiness(host, sources));
        try {
            await expect.poll(() => hook.getCurrent().readKlipyConfigured?.()).toBe(true);
            expect(reads).toEqual([{ origin: writerUrl, writerCredential: true }]);
            writerSettings = {};
            revision++;
            publishHomeAccountChange(focused.serverId, undefined, { changeKinds: ['account'], accountSettingsAffects: true });
            await flushHookEffects();
            expect(reads).toHaveLength(1);
            publishHomeAccountChange(serverId, undefined, { changeKinds: ['account'], accountSettingsAffects: true });
            await expect.poll(() => hook.getCurrent().readKlipyConfigured?.()).toBe(false);
            expect(reads).toEqual(Array.from({ length: 2 }, () => ({ origin: writerUrl, writerCredential: true })));
        } finally {
            await hook.unmount();
        }
    });
});
