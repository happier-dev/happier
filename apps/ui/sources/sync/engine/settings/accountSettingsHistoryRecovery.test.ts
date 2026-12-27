import { AsyncLocalStorage } from 'node:async_hooks';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PROFILE_TRANSFER_ROUTE_V1, sealProfileTransferContentV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createAccountSettingsHttpBoundary } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();

it.each([
    { source: 'current', homeSuffix: '2z', retained: false, transferred: false },
    { source: 'retained', homeSuffix: '3z', retained: true, transferred: false },
    { source: 'retained-with-transfer', homeSuffix: '4z', retained: true, transferred: true },
    // 0.2 wrote Settings as a bare secretbox without a kind mark.
    { source: 'released', homeSuffix: '5z', retained: true, transferred: false },
])('restores $source Settings using only the necessary authority reads', async ({ source, homeSuffix, retained, transferred }) => {
    const homeId = `srv_01jbr9mpvxt8a3h4nq6y7k5w${homeSuffix}`;
    const sourceUrl = `https://settings-history-${source}.example.test`;
    const accountId = `settings-history-${source}`;
    const previousSecret = new Uint8Array(32).fill(41);
    const previousRoot = deriveAccountContentRootV2(previousSecret);
    const intermediateRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(42));
    const currentSecret = new Uint8Array(32).fill(43);
    const currentRoot = deriveAccountContentRootV2(currentSecret);
    const rotated = await createRotatedRecoveryAccountFixture({
        homeId, accountId, previousSecret, currentSecret, additionalPredecessorRoots: [intermediateRoot],
    });
    const credentials = {
        token: createAccountTokenForTests(accountId), secret: encodeBase64(currentSecret, 'base64url'),
        recoveryLocator: rotated.recoveryLocator, legacyContentKey: rotated.legacyContentKey,
    };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 12 });
    const sealSettings = (contentRoot: Uint8Array, payload: Record<string, unknown>) => ({
        t: 'encrypted' as const,
        c: sealAccountScopedBlobCiphertext({
            kind: 'account_settings', material: { type: 'contentRoot', contentRoot }, payload, writePolicy,
            randomBytes: tweetnacl.randomBytes,
        }),
    });
    const revisionDocument = {
        preferredLanguage: 'de', profiles: [{ id: 'old-profile' }], schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
    };
    const releasedNonce = new Uint8Array(tweetnacl.secretbox.nonceLength).fill(7);
    const revision = source === 'released' ? {
        t: 'encrypted' as const,
        c: encodeBase64(Uint8Array.from([...releasedNonce, ...tweetnacl.secretbox(
            new TextEncoder().encode(JSON.stringify(revisionDocument)), releasedNonce, previousSecret)]), 'base64'),
    } : sealSettings(retained ? previousRoot : currentRoot, revisionDocument);
    const baseline = { preferredLanguage: 'en', profiles: [{ id: 'kept-profile' }], schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION };
    const transferRevision = 2;
    const transferControl = transferred ? {
        status: 'present', revision: transferRevision,
        content: sealProfileTransferContentV1({
            mode: 'e2ee', material: { type: 'contentRoot', contentRoot: previousRoot }, writePolicy,
            record: { v: 1, phase: 'active', sourceSettingsVersion: 3, migratedLogicalRevision: 1, inventory: [] },
        }),
    } : { status: 'absent' };
    const settings = createAccountSettingsHttpBoundary({ serverUrl: sourceUrl,
        initialAccounts: [{ accountId, snapshot: { content: null, version: 0 } }],
    });
    let version = 0;
    let backgroundHistoryReads = 0;
    // Real Account startup may still do its own reads. Measure this restore's requests from revision selection.
    const restoreRequests = new AsyncLocalStorage<{
        revisionReads: number; currentnessReads: number; historyReads: number; writes: number;
    }>();
    const measure = async <T>(restore: () => Promise<T>) => {
        const counts = { revisionReads: 0, currentnessReads: 0, historyReads: 0, writes: 0 };
        return { result: await restoreRequests.run(counts, restore), counts };
    };
    const fixture = await restoreServerAccountForTest({
        serverUrl: sourceUrl, serverIdentityId: homeId, accountId, credentials,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            const counts = restoreRequests.getStore();
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') {
                if (counts?.revisionReads) counts.currentnessReads += 1;
                return Response.json({ ...rotated.currentness, accountScopedWriteV2At: 12, settingsVersion: version });
            }
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(transferControl);
            if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
                if (counts) counts.historyReads += 1;
                else backgroundHistoryReads += 1;
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                expect(JSON.parse(String(init?.body))).toEqual({ homeId, accountId, locator: rotated.recoveryLocator });
                return Response.json(rotated.historyResponse);
            }
            if (path === '/v2/account/settings/history/3') {
                if (counts) counts.revisionReads += 1;
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                return Response.json({ content: revision, version: 3, createdAt: '2026-01-01T00:00:00.000Z' });
            }
            const response = settings.handle(url, init);
            if (response?.ok && init?.method === 'POST' && path === '/v2/account/settings' && counts?.revisionReads) {
                expect(JSON.parse(String(init.body)).expectedProfileTransferRevision)
                    .toBe(transferred ? transferRevision : 'absent');
                counts.writes += 1;
            }
            return response ?? null;
        },
    });
    try {
        const settingsScope = { serverId: fixture.serverId, accountId };
        await vi.waitFor(() => expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual(settingsScope));
        const encryption = readScopedAccountEncryption(fixture.serverId);
        if (!encryption) throw new Error('Expected the applied Account cipher');
        await expect(encryption.borrowAdmittedRotatedContentRoot(rotated.currentness.rotatedContentKeyFingerprint)).resolves.toEqual(currentRoot);
        expect(backgroundHistoryReads).toBe(0);

        version = 7;
        settings.replaceAccountSettings(accountId, {
            version, content: sealSettings(retained ? intermediateRoot : currentRoot, baseline),
        });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const restore = (expectedSettingsVersion: number) => measure(() => executor.execute('settings.invoke', {
            anchor: 'account.settingsHistory',
            input: { kind: 'account_settings_history_restore', historyVersion: 3, expectedSettingsVersion },
        }, {
            serverId: fixture.serverId, surface: 'ui', authority: 'present_user',
            actionCaller: { kind: 'host' }, presentUserConfirmation: { actionId: 'settings.invoke' },
        }));
        const changed = await restore(version);
        expect(changed.result).toMatchObject({
            ok: true, result: { status: 'completed', value: { status: 'applied', settingsVersion: 8 } },
        });
        expect.soft(changed.counts).toEqual({ revisionReads: 1, currentnessReads: 2, historyReads: retained ? 1 : 0, writes: 1 });

        const saved = settings.handle(`${sourceUrl}/v2/account/settings`, {
            headers: { authorization: `Bearer ${credentials.token}` },
        });
        const snapshot = AccountSettingsV2GetResponseSchema.parse(await saved?.json());
        expect(snapshot.version).toBe(8);
        if (snapshot.content?.t !== 'encrypted') throw new Error('Expected an encrypted Settings write');
        const opened = openAccountScopedBlobCiphertext({
            kind: 'account_settings', ciphertext: snapshot.content.c, material: { type: 'contentRoot', contentRoot: currentRoot },
        });
        expect(opened).toMatchObject({ format: 'account_scoped_v2', value: { preferredLanguage: 'de' } });
        if (transferred) expect(opened?.value).not.toHaveProperty('profiles');
        else expect(opened?.value).toHaveProperty('profiles', baseline.profiles);

        version = 8;
        const unchanged = await restore(version);
        expect(unchanged.result).toMatchObject({
            ok: true, result: { status: 'completed', value: { status: 'unchanged', settingsVersion: 8 } },
        });
        // The first restore already normalized history at this head. Repeating it reads the selected revision and currentness only.
        expect(unchanged.counts).toEqual({ revisionReads: 1, currentnessReads: 2, historyReads: 0, writes: 0 });
    } finally {
        await fixture.dispose();
    }
});

async function openPlainAccount(name: string, homeSuffix: string, initial: Record<string, unknown>) {
    const homeId = `srv_01jbr9mpvxt8a3h4nq6y7k5w${homeSuffix}`;
    const serverUrl = `https://${name}.example.test`;
    const accountId = name;
    const home = { raw: initial, version: 7, posts: 0, holdFirstRefusal: undefined as Promise<void> | undefined };
    const document = () => ({ content: { t: 'plain', v: home.raw }, version: home.version });
    const fixture = await restoreServerAccountForTest({
        serverUrl, serverIdentityId: homeId, accountId, credentials: { token: createAccountTokenForTests(accountId) },
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId }));
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
            if (path === '/v2/account/settings/history/3') return Response.json({ version: 3, createdAt: '2026-01-01T00:00:00.000Z',
                content: { t: 'plain', v: { showLineNumbers: true, schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION } } });
            if (path !== '/v2/account/settings') return null;
            if (init?.method !== 'POST') return Response.json(document());
            const request = JSON.parse(String(init.body)) as { expectedVersion: number; content: { t: 'plain'; v: Record<string, unknown> } };
            const refusal = ++home.posts === 1 ? home.holdFirstRefusal : undefined;
            // Another device saved first, so this write is refused.
            if (refusal) { home.raw = { ...home.raw, analyticsOptOut: true }; home.version += 1; }
            if (request.expectedVersion !== home.version) {
                const refused = Response.json({ success: false, error: 'version-mismatch', currentVersion: home.version,
                    currentContent: document().content }, { status: 409 });
                await refusal;
                return refused;
            }
            home.raw = request.content.v;
            home.version += 1;
            return Response.json({ success: true, version: home.version });
        },
    });
    const scope = { serverId: fixture.serverId, accountId };
    await vi.waitFor(() => expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual(scope));
    const { storage } = await import('@/sync/domains/state/storage');
    await vi.waitFor(() => expect(storage.getState()).toMatchObject({ settingsScope: scope, settingsVersion: 7 }));
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    const executor = createDefaultActionExecutor();
    const context = { serverId: fixture.serverId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    return {
        fixture, home, scope, executor, context, sync: getSyncSingleton(),
        restore: (expectedSettingsVersion: number) => executor.execute('settings.invoke', {
            anchor: 'account.settingsHistory',
            input: { kind: 'account_settings_history_restore', historyVersion: 3, expectedSettingsVersion },
        }, { ...context, presentUserConfirmation: { actionId: 'settings.invoke' } }),
    };
}

it('sends a waiting edit before a restore, so the edit cannot undo it afterwards', async () => {
    const { fixture, home, scope, sync, restore } = await openPlainAccount('settings-restore-waiting', '6z', { showLineNumbers: true });
    try {
        sync.applySettings({ showLineNumbers: false }, { expectedSettingsScope: scope });
        expect(home.posts).toBe(0);
        expect(await restore(7)).toMatchObject({ ok: true,
            result: { status: 'completed', value: { status: 'conflict', currentSettingsVersion: 8 } } });
        expect(home).toMatchObject({ version: 8, raw: { showLineNumbers: false } });

        // Asked for again from the version now shown, the restore has the last word.
        expect(await restore(8)).toMatchObject({ ok: true,
            result: { status: 'completed', value: { status: 'applied', settingsVersion: 9 } } });
        await sync.sendWaitingAccountSettings(scope);
        expect(home).toMatchObject({ version: 9, raw: { showLineNumbers: true } });
    } finally {
        await fixture.dispose();
    }
});

it('lets an earlier change that is still being saved finish before a restore', async () => {
    const { fixture, home, executor, context, restore } = await openPlainAccount('settings-restore-saving', '7z', {
        showLineNumbers: false, actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'actions.policy.set': ['ui'] } },
    });
    try {
        let release!: () => void;
        home.holdFirstRefusal = new Promise<void>(resolve => { release = resolve; });
        const change = executor.execute('actions.policy.set', { actionId: 'session.stop', audience: 'agent', mode: 'ask_first' }, context);
        await vi.waitFor(() => expect(home.posts).toBe(1));
        const restored = restore(8);
        // Without the shared order the restore settles here, and the older change is then written over it.
        await Promise.race([restored, new Promise(resolve => setTimeout(resolve, 1_000))]);
        expect(home).toMatchObject({ posts: 1, version: 8 });
        release();
        expect(await change).toMatchObject({ ok: true });
        expect(await restored).toMatchObject({ ok: true,
            result: { status: 'completed', value: { status: 'conflict', currentSettingsVersion: 9 } } });
    } finally {
        await fixture.dispose();
    }
});
