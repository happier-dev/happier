import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createServerAccountConnectionProbeHttpResponse } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

const native = {
    getCapabilities: () => ({ v: 1, platform: platform.os, events: ['ready'] }),
    prepareStorage: vi.fn(() => '/native/activity-alerts'),
    prepareContext: vi.fn((_serialized: string) => true),
    removeContext: vi.fn((_serverId: string, _accountId: string | null, _registrationId: string | null) => true),
    clearContext: vi.fn(() => true),
    updateAndroidPreviewCredential: (serverId: string, accountId: string | null, token: string | null) => {
        if (token === null) {
            if (androidSlotRemovalUnavailable) return false;
            if (accountId === null) {
                for (const scope of androidSlot.keys()) {
                    if (JSON.parse(scope)[0] === serverId) androidSlot.delete(scope);
                }
            } else {
                androidSlot.delete(JSON.stringify([serverId, accountId]));
            }
        } else {
            if (androidSlotWriteUnavailable || accountId === null) return false;
            androidSlot.set(JSON.stringify([serverId, accountId]), token);
        }
        return true;
    },
};
const androidSlot = new Map<string, string>();
let androidSlotRemovalUnavailable = false;
let androidSlotWriteUnavailable = false;
const runtimeFetch = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ os: 'ios' as 'ios' | 'android' }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const runtime = await createReactNativeWebMock({ Platform: { OS: 'ios' } });
    return { ...runtime, Platform: { ...runtime.Platform, get OS() { return platform.os; } } };
});

const { reconcileHomeRemoteAlertEnrollment } = await import('./homeRemoteAlertEnrollment');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { saveLocalSettings } = await import('@/sync/domains/state/settingsPersistence');
const { localSettingsDefaults } = await import('@/sync/domains/settings/localSettings');

const HOME = {
    serverId: 'srv_home_a',
    accountId: 'account-a',
    apiEndpoint: 'https://home-a.example.test',
    token: 'ExponentPushToken[device]',
    registrationId: 'row-a',
} as const;

type EnrollmentHome = { [Key in keyof typeof HOME]: string };

function fixtureAppToken(nonce: string, accountId: string = HOME.accountId): string {
    const claims = Buffer.from(JSON.stringify({ sub: accountId, nonce })).toString('base64url');
    return `e30.${claims}.sig`;
}

const ACCOUNT_SETTINGS = { sessionRemoteAlertsEnabled: true } as const;

function deviceSettings(previewBehavior: 'include_preview' | 'status_only'): Record<string, unknown> {
    return {
        deviceRemoteAlertsEnabled: true,
        attentionDeviceOverridesV1: {
            enabled: true,
            privacy: { previewBehavior },
        },
    };
}

/** The canonical device attention-policy write the settings UI performs. */
function saveDevicePreviewBehavior(previewBehavior: 'include_preview' | 'status_only'): void {
    saveLocalSettings({
        ...localSettingsDefaults,
        deviceRemoteAlertsEnabled: true,
        attentionDeviceOverridesV1: {
            ...localSettingsDefaults.attentionDeviceOverridesV1,
            enabled: true,
            privacy: { previewBehavior },
        },
    });
}

function publishedRemoteAlertBodies(): Array<Record<string, unknown>> {
    return runtimeFetch.mock.calls
        .map(([params]) => (params as { init?: RequestInit }).init?.body)
        .filter((body): body is string => typeof body === 'string')
        .map((body) => JSON.parse(body) as Record<string, unknown>)
        .filter((body) => body.remoteAlerts !== undefined);
}

function preparedPreviewCeilings(): string[] {
    return native.prepareContext.mock.calls.map(([serialized]) => {
        const envelope = JSON.parse(serialized) as { homes: Array<{ previewCeiling: string }> };
        return envelope.homes.map((home) => home.previewCeiling).join(',');
    });
}

type EnrollmentOverrides = Readonly<{
    readCurrentPolicyInputs?: () => Promise<Readonly<{ accountSettings: unknown; localSettings: unknown }> | null>;
    isStillCurrent?: () => Promise<boolean>;
    localSettings?: unknown;
    ordinaryPush?: boolean;
    home?: EnrollmentHome;
    accountSettings?: unknown;
    credentials?: Parameters<typeof reconcileHomeRemoteAlertEnrollment>[0]['credentials'];
}>;

async function runEnrollment(params: Readonly<{
    scheduleReconciliation: () => void;
    log?: { log: (message: string) => void };
}> & EnrollmentOverrides): Promise<void> {
    const home = params.home ?? HOME;
    await reconcileHomeRemoteAlertEnrollment({
        credentials: params.credentials ?? (params.ordinaryPush
            ? { token: 'home-a-token', secret: encodeBase64(new Uint8Array(32).fill(0x25), 'base64url') }
            : { token: 'home-a-token' }),
        token: home.token,
        apiEndpoint: home.apiEndpoint,
        serverId: home.serverId,
        accountId: home.accountId,
        accountSettings: params.accountSettings ?? (params.ordinaryPush ? {} : ACCOUNT_SETTINGS),
        ...(params.ordinaryPush ? { homeServerIdentityId: 'srv_portable_a', remoteAlertsEnabled: false } : {}),
        accountConsentKnown: true,
        localSettings: params.localSettings ?? deviceSettings('include_preview'),
        readCurrentPolicyInputs: params.readCurrentPolicyInputs
            ?? (async () => ({ accountSettings: params.accountSettings ?? ACCOUNT_SETTINGS, localSettings: deviceSettings('include_preview') })),
        scheduleReconciliation: params.scheduleReconciliation,
        isStillCurrent: params.isStillCurrent ?? (async () => true),
        log: params.log ?? { log: () => undefined },
    });
}

/**
 * Pause the reconciliation at its Account-encryption read — the last await
 * before the captured device policy is prepared and published.
 */
function installHomeResponses(options: Readonly<{
    failPublish?: boolean;
    home?: EnrollmentHome;
    followingProjectionUnavailable?: boolean;
    accountStatus?: 'current' | 'disabled' | 'stale';
    devicePolicy?: Record<string, unknown>;
    encryptionCurrentness?: Record<string, unknown>;
    readMachines?: (init: RequestInit | undefined) => Response;
}> = {}): {
    releaseEncryptionRead: () => void;
    encryptionReadStarted: Promise<void>;
} {
    const encryptionRead = createDeferred<void>();
    let signalStarted!: () => void;
    const encryptionReadStarted = new Promise<void>((resolve) => { signalStarted = resolve; });
    runtimeFetch.mockImplementation(async (params: { url: string; init?: RequestInit }) => {
        const url = String(params.url);
        if (options.failPublish && url.endsWith('/v1/push-tokens') && params.init?.method === 'POST') {
            throw new Error('home unreachable');
        }
        if (url.endsWith('/v1/push-tokens?projectionVersion=2')) {
            const home = options.home ?? HOME;
            expect(new URL(url).origin).toBe(new URL(home.apiEndpoint).origin);
            const registration = {
                id: home.registrationId, token: home.token, createdAt: 1, updatedAt: 1, clientServerUrl: null,
            };
            if (options.followingProjectionUnavailable) return Response.json({ tokens: [registration] });
            return Response.json({
                v: 2,
                accountRemoteAlerts: { settingsVersion: 1, status: options.accountStatus ?? 'current' },
                tokens: [{ ...registration, remoteAlerts: options.devicePolicy ?? null }],
            });
        }
        if (url.endsWith('/v1/account/encryption/currentness')) {
            signalStarted();
            await encryptionRead.promise;
            return Response.json(options.encryptionCurrentness ?? {
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
            });
        }
        if (url.endsWith('/v1/machines/read-batch') && options.readMachines) return options.readMachines(params.init);
        return new Response(null, { status: 204 });
    });
    // `retry: 'none'` requests (currentness read, token registration) travel through the canonical HTTP
    // owner, whose only boundary is the runtime fetch; route it to the same recorder.
    setRuntimeFetch((input, init) => createServerAccountConnectionProbeHttpResponse(new URL(String(input)).pathname)
        ?? runtimeFetch({ url: String(input), init }));
    return { releaseEncryptionRead: () => encryptionRead.resolve(), encryptionReadStarted };
}

describe('exact-Home remote alert enrollment against device policy mutations', () => {
    let restoreNativeModule: () => void;

    beforeEach(() => {
        androidSlot.clear();
        restoreNativeModule = installOptionalNativeModuleForTests('HappierActivityNotifications', native);
        runtimeFetch.mockReset();
        native.prepareContext.mockClear();
        native.removeContext.mockClear();
        native.clearContext.mockClear();
        saveDevicePreviewBehavior('include_preview');
        native.clearContext.mockClear();
    });

    afterEach(() => {
        restoreNativeModule();
        androidSlotRemovalUnavailable = false;
        androidSlotWriteUnavailable = false;
        platform.os = 'ios';
        resetRuntimeFetch();
        vi.clearAllMocks();
    });

    it('publishes the current device policy when it does not move during the cycle', async () => {
        installHomeResponses().releaseEncryptionRead();
        const scheduleReconciliation = vi.fn();

        await runEnrollment({ scheduleReconciliation });

        expect(publishedRemoteAlertBodies()).toEqual([{
            token: HOME.token,
            remoteAlerts: {
                registrationId: HOME.registrationId,
                policy: expect.objectContaining({ enabled: true, previewCeiling: 'include_preview' }),
            },
        }]);
        expect(preparedPreviewCeilings()).toEqual(['include_preview']);
        expect(scheduleReconciliation).not.toHaveBeenCalled();
    });

    it('withdraws prepared previews only for the Home that reconnects', async () => {
        const firstProfile = await upsertServerProfile({ serverUrl: 'https://preview-home-a.example.test' });
        const secondProfile = await upsertServerProfile({ serverUrl: 'https://preview-home-b.example.test' });
        for (const profile of [firstProfile, secondProfile]) {
            const home = { ...HOME, apiEndpoint: profile.serverUrl, serverId: profile.id };
            installHomeResponses({ home }).releaseEncryptionRead();
            await runEnrollment({ home, scheduleReconciliation: vi.fn() });
        }
        expect(native.prepareContext.mock.calls.map(([serialized]) => {
            const envelope = JSON.parse(serialized) as { homes: Array<{ serverId: string }> };
            return envelope.homes.map(({ serverId }) => serverId);
        })).toEqual([[firstProfile.id], [secondProfile.id]]);

        native.removeContext.mockClear();
        native.clearContext.mockClear();
        invalidateAccountEncryptionModeCache({ serverId: secondProfile.id, reason: 'transport-withdrawal' });

        expect(native.removeContext.mock.calls).toEqual([[secondProfile.id, null, null]]);
        expect(native.clearContext).not.toHaveBeenCalled();

        invalidateAccountEncryptionModeCache();
        expect(native.clearContext).toHaveBeenCalledTimes(1);
    });

    describe('a device switched off while the Account shares nothing', () => {
        const off = { ...deviceSettings('status_only'), deviceRemoteAlertsEnabled: false };
        const published = { v: 1, enabled: false, nativeConsumer: 'ios_service_extension_v1', quietHoursOverride: { mode: 'account' },
            foregroundBehavior: 'account', previewCeiling: 'account', soundVolume: 1 };
        const run = (localSettings: unknown) => runEnrollment({ accountSettings: { sessionRemoteAlertsEnabled: false }, localSettings,
            readCurrentPolicyInputs: async () => ({ accountSettings: { sessionRemoteAlertsEnabled: false }, localSettings }), scheduleReconciliation: vi.fn() });

        it.each(['disabled', 'stale'] as const)('tells the Home it is off when the Account choice there is %s', async (accountStatus) => {
            installHomeResponses({ accountStatus }).releaseEncryptionRead();
            await run(off);
            expect(publishedRemoteAlertBodies()).toEqual([{ token: HOME.token, remoteAlerts: { registrationId: HOME.registrationId, policy: published } }]);
            // The device's own preview ceiling still reaches its native consumer.
            expect(preparedPreviewCeilings()).toEqual(['status_only']);
        });

        it('keeps the Home told while this cycle cannot prepare the device', async () => {
            installHomeResponses({ accountStatus: 'disabled', devicePolicy: published, encryptionCurrentness: { mode: 'e2ee', version: 1,
                signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1 } }).releaseEncryptionRead();
            await run(off);
            expect(publishedRemoteAlertBodies()).toEqual([]);
        });

        it('tells the Home while the device cannot store anything', async () => {
            native.prepareStorage.mockImplementationOnce(() => { throw new Error('storage locked'); });
            installHomeResponses({ accountStatus: 'disabled' }).releaseEncryptionRead();
            await run(off);
            expect(publishedRemoteAlertBodies()).toEqual([{ token: HOME.token, remoteAlerts: { registrationId: HOME.registrationId, policy: published } }]);
            expect(preparedPreviewCeilings()).toEqual([]);
        });

        it('takes it back once the device is on again', async () => {
            installHomeResponses({ accountStatus: 'disabled', devicePolicy: published }).releaseEncryptionRead();
            await run(deviceSettings('include_preview'));
            expect(publishedRemoteAlertBodies()).toEqual([{ token: HOME.token, remoteAlerts: { registrationId: HOME.registrationId, policy: null } }]);
        });
    });

    it('withdraws enrollment instead of crashing when a Home answers without recipient readiness', async () => {
        // A released Home that predates the readiness projection omits the field. That is
        // "not ready" — dereferencing it would throw out of the whole enrollment cycle.
        installHomeResponses({
            encryptionCurrentness: {
                mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 1,
            },
        }).releaseEncryptionRead();
        const scheduleReconciliation = vi.fn();

        await runEnrollment({ scheduleReconciliation });

        expect(preparedPreviewCeilings()).toEqual([]);
        expect(native.removeContext.mock.calls).toEqual([[HOME.serverId, HOME.accountId, HOME.registrationId]]);
    });

    it('never prepares or publishes a captured policy after a device privacy mutation', async () => {
        const responses = installHomeResponses();
        const scheduleReconciliation = vi.fn();

        const run = runEnrollment({ scheduleReconciliation });
        await responses.encryptionReadStarted;
        saveDevicePreviewBehavior('status_only');
        responses.releaseEncryptionRead();
        await run;

        expect(preparedPreviewCeilings()).toEqual([]);
        expect(publishedRemoteAlertBodies()).toEqual([]);
        expect(native.removeContext.mock.calls).toEqual([[HOME.serverId, HOME.accountId, HOME.registrationId]]);
        expect(scheduleReconciliation).toHaveBeenCalledTimes(1);
    });

    it('discards a stale cycle even when the Home policy reread is unavailable', async () => {
        const responses = installHomeResponses();
        const scheduleReconciliation = vi.fn();

        const run = runEnrollment({
            scheduleReconciliation,
            // An unavailable reread cannot prove the captured policy is current.
            readCurrentPolicyInputs: async () => null,
        });
        await responses.encryptionReadStarted;
        saveDevicePreviewBehavior('status_only');
        responses.releaseEncryptionRead();
        await run;

        expect(preparedPreviewCeilings()).toEqual([]);
        expect(publishedRemoteAlertBodies()).toEqual([]);
        expect(native.removeContext.mock.calls).toEqual([[HOME.serverId, HOME.accountId, HOME.registrationId]]);
        expect(scheduleReconciliation).toHaveBeenCalledTimes(1);
    });

    it('never republishes an older prepared context after the exact Account settings persisted during enrollment', async () => {
        const responses = installHomeResponses();
        const scheduleReconciliation = vi.fn();
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');

        const run = runEnrollment({ scheduleReconciliation });
        await responses.encryptionReadStarted;
        saveAccountSettings({ serverId: HOME.serverId, accountId: HOME.accountId }, {
            ...settingsDefaults,
            attentionDeliveryPolicyV1: {
                ...settingsDefaults.attentionDeliveryPolicyV1,
                quietHours: {
                    enabled: true,
                    timezone: 'Europe/Zurich',
                    windows: [{ startLocalTime: '22:00', endLocalTime: '07:00' }],
                },
            },
        }, 1);
        responses.releaseEncryptionRead();
        await run;

        expect(preparedPreviewCeilings()).toEqual([]);
        expect(publishedRemoteAlertBodies()).toEqual([]);
        expect(scheduleReconciliation).toHaveBeenCalledTimes(1);
    });

    it('Android keeps enrollment scoped to the app credential across new Home and sign-out', async () => {
        platform.os = 'android';
        const firstProfile = await upsertServerProfile({ serverUrl: 'https://android-home-a.example.test' });
        const firstHome = { ...HOME, apiEndpoint: firstProfile.serverUrl, serverId: firstProfile.id };
        const firstScope = JSON.stringify([firstHome.serverId, firstHome.accountId]);
        const firstCredential = { token: fixtureAppToken('first-home'), refreshCredential: 'hpr1.fixture.before' };
        const rotatedCredential = { token: fixtureAppToken('first-home-renewed'), refreshCredential: 'hpr1.fixture.after' };
        const latestCredential = { token: fixtureAppToken('first-home-restored'), refreshCredential: 'hpr1.fixture.latest' };
        const secondCredential = {
            token: fixtureAppToken('second-home'),
            secret: encodeBase64(new Uint8Array(32).fill(0x25), 'base64url'),
        };

        expect(await TokenStorage.setCredentialsForServerUrl(firstHome.apiEndpoint, firstHome, firstCredential)).toBe(true);
        expect.soft(androidSlot.get(firstScope), 'ordinary sign-in writes its access bearer to the Android slot')
            .toBe(firstCredential.token);
        const firstRead = await TokenStorage.getCredentialsForServerUrl(firstHome.apiEndpoint, firstHome);
        expect(firstRead).toEqual(firstCredential);
        if (!firstRead) throw new Error('first synthetic Home requires app credential authority');

        installHomeResponses({ home: firstHome }).releaseEncryptionRead();
        await runEnrollment({ home: firstHome, credentials: firstRead, scheduleReconciliation: vi.fn() });

        const rotate = (credentials: typeof firstCredential, next = rotatedCredential) => refreshStoredCredentialsForServer({
            serverUrl: firstHome.apiEndpoint,
            serverId: firstHome.serverId,
            credentials,
            force: true,
            request: async (_path, init) => {
                expect(JSON.parse(String(init.body))).toEqual({ refreshCredential: credentials.refreshCredential });
                return Response.json(next);
            },
        });
        expect(await rotate(firstCredential)).toEqual(rotatedCredential);
        expect.soft(androidSlot.get(firstScope), 'ordinary refresh replaces the Android slot value')
            .toBe(rotatedCredential.token);
        const rotatedRead = await TokenStorage.getCredentialsForServerUrl(firstHome.apiEndpoint, firstHome);
        expect(rotatedRead).toEqual(rotatedCredential);
        if (!rotatedRead) throw new Error('ordinary refresh must preserve the first Home sign-in');
        await runEnrollment({ home: firstHome, credentials: rotatedRead, scheduleReconciliation: vi.fn() });

        // Use the same Account ID on a different Home so the wrong Home cannot
        // pass by looking up only the Account. Create the second profile while
        // the first sign-in and native projection still exist.
        const secondProfile = await upsertServerProfile({ serverUrl: 'https://android-home-b.example.test' });
        const secondHome = { ...firstHome, serverId: secondProfile.id, apiEndpoint: secondProfile.serverUrl, registrationId: 'row-b' };
        const secondScope = JSON.stringify([secondHome.serverId, secondHome.accountId]);
        expect(await TokenStorage.getCredentialsForServerUrl(secondHome.apiEndpoint, secondHome)).toBeNull();
        expect(await TokenStorage.setCredentialsForServerUrl(secondHome.apiEndpoint, secondHome, secondCredential)).toBe(true);
        expect.soft(androidSlot.get(secondScope), 'a new Home writes its own scoped Android slot value')
            .toBe(secondCredential.token);
        const secondRead = await TokenStorage.getCredentialsForServerUrl(secondHome.apiEndpoint, secondHome);
        expect(secondRead).toEqual(secondCredential);
        if (!secondRead) throw new Error('second synthetic Home requires app credential authority');

        installHomeResponses({
            home: secondHome,
            encryptionCurrentness: {
                mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: 'signing',
                contentKeyFingerprint: 'content', updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' },
            },
        }).releaseEncryptionRead();
        const privateDeviceSettings = deviceSettings('status_only');
        await runEnrollment({
            home: secondHome,
            credentials: secondRead,
            localSettings: privateDeviceSettings,
            readCurrentPolicyInputs: async () => ({ accountSettings: ACCOUNT_SETTINGS, localSettings: privateDeviceSettings }),
            scheduleReconciliation: vi.fn(),
        });

        const payloads = native.prepareContext.mock.calls.map(([serialized]) => serialized);
        const firstProjection = expect.objectContaining({ homes: [expect.objectContaining({
            serverId: firstHome.serverId, accountId: firstHome.accountId, registrationId: firstHome.registrationId,
            previewCeiling: 'include_preview', credential: expect.objectContaining({ encryptionMode: 'plain' }),
        })] });
        expect(payloads.map((serialized) => JSON.parse(serialized))).toEqual([
            firstProjection,
            firstProjection,
            expect.objectContaining({ homes: [expect.objectContaining({
                serverId: secondHome.serverId, accountId: secondHome.accountId, registrationId: secondHome.registrationId,
                previewCeiling: 'status_only', credential: expect.objectContaining({ encryptionMode: 'legacy_e2ee' }),
            })] }),
        ]);

        androidSlotWriteUnavailable = true;
        expect(await rotate(rotatedCredential, latestCredential)).toEqual(latestCredential);
        androidSlotWriteUnavailable = false;
        expect([...androidSlot], 'a failed refresh mirror write removes only its previous native bearer')
            .toEqual([[secondScope, secondCredential.token]]);
        const latestRead = await TokenStorage.getCredentialsForServerUrl(firstHome.apiEndpoint, firstHome);
        expect(latestRead).toEqual(latestCredential);
        if (!latestRead) throw new Error('ordinary refresh must preserve the first Home sign-in');
        installHomeResponses({ home: firstHome }).releaseEncryptionRead();
        await runEnrollment({ home: firstHome, credentials: latestRead, scheduleReconciliation: vi.fn() });
        expect(androidSlot.get(firstScope), 'ordinary enrollment restores the committed bearer').toBe(latestCredential.token);
        const recoveryPayload = native.prepareContext.mock.calls.at(-1)?.[0];
        expect(recoveryPayload && JSON.parse(recoveryPayload)).toEqual(firstProjection);

        native.removeContext.mockClear();
        androidSlotRemovalUnavailable = true;
        const refusedSignOut = await TokenStorage.removeCredentialsForServerUrl(firstHome.apiEndpoint, firstHome);
        androidSlotRemovalUnavailable = false;
        expect.soft(refusedSignOut, 'slot clearing failure refuses app sign-out').toBe(false);
        expect.soft(await TokenStorage.getCredentialsForServerUrl(firstHome.apiEndpoint, firstHome),
            'app credential persists until its Android slot can be cleared').toEqual(latestCredential);
        expect.soft(native.removeContext.mock.calls, 'projection withdrawal waits for successful scoped sign-out').toEqual([]);

        native.removeContext.mockClear();
        expect(await TokenStorage.removeCredentialsForServerUrl(firstHome.apiEndpoint, firstHome)).toBe(true);
        expect(await TokenStorage.getCredentialsForServerUrl(firstHome.apiEndpoint, firstHome)).toBeNull();
        expect(await TokenStorage.getCredentialsForServerUrl(secondHome.apiEndpoint, secondHome)).toEqual(secondCredential);
        expect(native.removeContext.mock.calls).toEqual([[firstHome.serverId, null, null]]);
        expect.soft([...androidSlot], 'sign-out clears only its Home from the Android slot')
            .toEqual([[secondScope, secondCredential.token]]);
        native.prepareContext.mockClear();
        await runEnrollment({ home: firstHome, credentials: latestRead, scheduleReconciliation: vi.fn() });
        expect(native.prepareContext).not.toHaveBeenCalled();
        expect([...androidSlot]).toEqual([[secondScope, secondCredential.token]]);
        expect([...payloads, recoveryPayload ?? ''].some((serialized) => [firstCredential, rotatedCredential, latestCredential, secondCredential]
            .some(({ token }) => serialized.includes(token))),
        'Android enrollment wrote a bearer to the native projection').toBe(false);
        expect([...payloads, recoveryPayload ?? ''].some((serialized) => [firstCredential, rotatedCredential, latestCredential]
            .some(({ refreshCredential }) => serialized.includes(refreshCredential)))).toBe(false);

        // Expo SecureStore can report an absent item after losing its key while
        // the independently protected native slot remains readable.
        const unavailableProfile = await upsertServerProfile({ serverUrl: 'https://android-home-unavailable.example.test' });
        const unavailableHome = { ...firstHome, serverId: unavailableProfile.id, apiEndpoint: unavailableProfile.serverUrl };
        const unavailableScope = JSON.stringify([unavailableHome.serverId, unavailableHome.accountId]);
        androidSlot.set(unavailableScope, fixtureAppToken('unavailable-app-record'));
        expect(await TokenStorage.getCredentialsForServerUrl(unavailableHome.apiEndpoint, unavailableHome)).toBeNull();
        expect(await TokenStorage.removeCredentialsForServerUrl(unavailableHome.apiEndpoint, unavailableHome)).toBe(true);
        expect.soft([...androidSlot], 'withdrawing a Home also clears a surviving native slot when Expo has lost its item')
            .toEqual([[secondScope, secondCredential.token]]);

        const reconnectProfile = await upsertServerProfile({ serverUrl: 'https://android-home-reconnect.example.test' });
        const reconnectHome = { ...firstHome, serverId: reconnectProfile.id, apiEndpoint: reconnectProfile.serverUrl };
        const reconnectScope = JSON.stringify([reconnectHome.serverId, reconnectHome.accountId]);
        const displacedAccount = 'previous-account';
        const displacedScope = JSON.stringify([reconnectHome.serverId, displacedAccount]);
        const displacedToken = fixtureAppToken('reconnect-home-displaced', displacedAccount);
        const reconnectCredential = { token: fixtureAppToken('reconnect-home') };
        androidSlot.set(displacedScope, displacedToken);
        expect(await TokenStorage.getCredentialsForServerUrl(reconnectHome.apiEndpoint, reconnectHome)).toBeNull();
        androidSlotRemovalUnavailable = true;
        const refusedReconnect = await TokenStorage.setCredentialsForServerUrl(reconnectHome.apiEndpoint, reconnectHome, reconnectCredential);
        androidSlotRemovalUnavailable = false;
        expect.soft(refusedReconnect, 'failed native clearance refuses a fresh app credential write').toBe(false);
        expect.soft(await TokenStorage.getCredentialsForServerUrl(reconnectHome.apiEndpoint, reconnectHome)).toBeNull();
        expect.soft(androidSlot.get(displacedScope), 'refused sign-in leaves the uncleared predecessor alone').toBe(displacedToken);
        expect(await TokenStorage.setCredentialsForServerUrl(reconnectHome.apiEndpoint, reconnectHome, reconnectCredential)).toBe(true);
        expect(await TokenStorage.getCredentialsForServerUrl(reconnectHome.apiEndpoint, reconnectHome)).toEqual(reconnectCredential);
        expect.soft(androidSlot.has(displacedScope), 'sign-in after lost app storage clears the displaced Account slot').toBe(false);
        expect(androidSlot.get(reconnectScope)).toBe(reconnectCredential.token);
        expect(androidSlot.get(secondScope), 'sign-in preserves the same Account on another Home').toBe(secondCredential.token);
    });

    it('prepares ordinary push for the exact registration without disclosing Following policy', async () => {
        installHomeResponses({
            followingProjectionUnavailable: true,
            encryptionCurrentness: {
                mode: 'e2ee', version: 1, settingsVersion: 4, signingKeyFingerprint: 'signing',
                contentKeyFingerprint: 'content', updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' },
            },
        }).releaseEncryptionRead();
        await runEnrollment({ ordinaryPush: true, scheduleReconciliation: vi.fn(), localSettings: deviceSettings('status_only') });
        const [serialized] = native.prepareContext.mock.calls[0] ?? [];
        const prepared = serialized && JSON.parse(serialized);
        expect(prepared).toMatchObject({
            homes: [{ registrationId: HOME.registrationId, homeServerIdentityId: 'srv_portable_a',
                remoteAlertsAllowed: false, previewCeiling: 'status_only', settingsVersion: 4,
                credential: { accountNoticeSelfWrappingKey: expect.any(String) } }],
        });
        expect(prepared.homes[0].credential).toEqual({
            token: 'home-a-token', encryptionMode: 'legacy_e2ee', accountNoticeSelfWrappingKey: expect.any(String),
        });
        expect(publishedRemoteAlertBodies()).toEqual([]);
    });

    it('prepares only the display name for a selected SELF-wrapped own Machine', async () => {
        const accountSecret = new Uint8Array(32).fill(0x25);
        const credentials = {
            token: `e30.${btoa(JSON.stringify({ sub: HOME.accountId }))}.signature`,
            secret: encodeBase64(accountSecret, 'base64url'),
            recoveryLocator: encodeBase64(deriveAccountSigningPublicKey(new Uint8Array(32).fill(0x24)), 'base64url'),
        };
        const encryption = await Encryption.create(accountSecret);
        const dataKey = new Uint8Array(32).fill(0x37);
        const dataEncryptionKey = encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'self', purpose: 'machine' }));
        const content = await encryption.openEncryption(dataKey);
        const base = createMachineFixture({ id: 'own-machine', metadataVersion: 7 });
        const metadata = encodeBase64((await content.encrypt([{ ...base.metadata, displayName: 'Private laptop', homeDir: '/private/path' }]))[0]!);
        const row = (id: string, accountId: string) => ({
            ...createPlainMachineRowFixture({ id, accountId, machine: { ...base, id } }), metadata, dataEncryptionKey, storageMode: 'e2ee' as const,
            access: { custodian: { accountId, displayName: 'Person' }, role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const },
        });
        installHomeResponses({
            encryptionCurrentness: {
                mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: 'signing',
                contentKeyFingerprint: 'content', updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' },
            },
            readMachines: init => createMachineReadBatchResponseFixture(JSON.parse(String(init?.body)), id =>
                id === 'own-machine' ? row(id, HOME.accountId) : row(id, 'other-account')),
        }).releaseEncryptionRead();
        await runEnrollment({ credentials, scheduleReconciliation: vi.fn(), accountSettings: {
            machineOfflineAlertsV1: { machineIds: ['own-machine', 'shared-machine'] },
        } });
        const [serialized] = native.prepareContext.mock.calls[0] ?? [];
        expect(serialized && JSON.parse(serialized)).toMatchObject({ v: 2, homes: [{ v: 2,
            machineOfflineNames: { 'own-machine': 'Private laptop' },
            credential: { token: credentials.token, encryptionMode: 'e2ee' },
        }] });
        const prepared = JSON.parse(serialized!).homes[0];
        expect(prepared.machineOfflineNames).not.toHaveProperty('shared-machine');
        expect(prepared.credential).toEqual({ token: credentials.token, encryptionMode: 'e2ee' });
        expect(serialized).not.toContain('/private/path');
        expect(serialized).not.toContain(dataEncryptionKey);
    });

    it('does not reschedule after a failed publish and keeps the current prepared context', async () => {
        installHomeResponses({ failPublish: true }).releaseEncryptionRead();
        const scheduleReconciliation = vi.fn();
        const messages: string[] = [];

        await runEnrollment({ scheduleReconciliation, log: { log: (message) => messages.push(message) } });

        expect(messages.some((message) => message.includes('Failed to publish remote alert enrollment'))).toBe(true);
        expect(preparedPreviewCeilings()).toEqual(['include_preview']);
        expect(native.removeContext).not.toHaveBeenCalled();
        expect(scheduleReconciliation).not.toHaveBeenCalled();
    });
});
