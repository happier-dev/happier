import { randomBytes, randomUUID } from 'node:crypto';
import { Expo, type ExpoPushMessage } from 'expo-server-sdk';
import { io } from 'socket.io-client';
import { createReleasedTokenGenerator } from '../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/accountSettings';
import { deriveExpoPushNotificationChannelFromLegacySettings } from '@happier-dev/protocol/account/settings/notificationChannels';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { executeSessionChangedBackgroundWakePayload } from '@/activity/notifications/backgroundWake/sessionChangedBackgroundWakeExecutor';
import { subscribeActivityLocalNotifications } from '@/activity/notifications/runtime/activityLocalNotificationBus';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { exchangeOpenHomeLegacyCredentialOnce } from '@/auth/flows/legacyHomeCredentialExchange';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { readOwnSignInId } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { storage } from '@/sync/domains/state/storage';
import { parseToken } from '@/utils/auth/parseToken';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { InvalidateSync } from '@/utils/sessions/sync';
import releasedSettings from './releasedAccountSettings.v0.2.28.fixture.json';

import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { authRoutes } from '../../../../../server/sources/app/api/routes/auth/authRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { pushRoutes } from '../../../../../server/sources/app/api/routes/push/pushRoutes';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { startSocket } from '../../../../../server/sources/app/api/socket';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { submitSessionActivityRemoteAlerts } from '../../../../../server/sources/app/activity/remoteAlerts/submitSessionActivityRemoteAlerts';
import { eventRouter } from '../../../../../server/sources/app/events/eventRouter';
import { stopLocalMachinePresenceTimeout } from '../../../../../server/sources/app/presence/timeout';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../../server/sources/storage/db';

installTokenStorageWebPlatformMocks();

const homeId = 'srv_released_phone_mute_upgrade';
const timeout = 180_000;
const bytes = (length: number) => new Uint8Array(randomBytes(length));
const messages: ExpoPushMessage[] = [];
let homeUrl: string;
let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let stopSocket: ReturnType<typeof startSocket>;
let device: ReturnType<typeof installLocalStorageMock>;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let releasedSignIns: Awaited<ReturnType<typeof createReleasedTokenGenerator>>;

beforeAll(async () => {
    vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync').mockImplementation(async batch => {
        messages.push(...batch);
        return batch.map(() => ({ status: 'ok', id: 'recorded' }));
    });
    vi.spyOn(Expo.prototype, 'getPushNotificationReceiptsAsync').mockResolvedValue({});
    database = await createLightSqliteHarness({ tempDirPrefix: 'released-phone-mute-', initAuth: true, initEncrypt: true, env: {
        AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_AUTH_REQUIRE_KEY_CHALLENGE_V2: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
        HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true', HAPPIER_SOCKET_ADAPTER: 'memory',
    } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    authRoutes(app);
    accountRoutes(app);
    artifactsRoutes(app);
    featuresRoutes(app);
    pushRoutes(app);
    sessionRoutes(app);
    stopSocket = startSocket(app);
    homeUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    releasedSignIns = await createReleasedTokenGenerator({ service: 'handy', seed: process.env.HANDY_MASTER_SECRET! });
}, timeout);
beforeEach(() => { device = installLocalStorageMock(); messages.length = 0; });
afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    resetRuntimeFetch();
    device.restore();
});
afterAll(async () => {
    await stopSocket?.();
    eventRouter.clearIo();
    await stopLocalMachinePresenceTimeout();
    await app?.close();
    await database?.close();
});

type Mode = 'plain' | 'e2ee';

async function createAccount(mode: Mode) {
    if (mode === 'plain') {
        const { id } = await db.account.create({ data: { encryptionMode: 'plain' } });
        const signIn = () => createAccountTokenForTests(id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        return { id, mode, secret: null, credentials: { token: await signIn() }, phoneSignIn: await signIn() };
    }
    const secret = bytes(32);
    const { token } = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret, requireKeyChallengeV2: true });
    const id = parseToken(token);
    await db.account.update({ where: { id }, data: { legacySignInsRevoked: false } });
    const signIn = () => releasedSignIns.new({ user: id, extras: { tokenEpoch: 0 } });
    const credentials = { token: await signIn(), secret: encodeBase64(secret, 'base64url') };
    return { id, mode, secret, credentials, phoneSignIn: await signIn() };
}
type TestAccount = Awaited<ReturnType<typeof createAccount>>;

async function openApp(account: TestAccount) {
    connection = await restoreServerAccountForTest({
        serverUrl: homeUrl, serverIdentityId: homeId, accountId: account.id, credentials: account.credentials,
        request: (input, init) => fetch(input, init),
    });
    if (account.mode === 'e2ee') void exchangeOpenHomeLegacyCredentialOnce(account.credentials);
    await getSyncSingleton().awaitBootstrapForegroundAcquisition();
    if (account.mode === 'e2ee') await vi.waitFor(async () => {
        const ownSignIn = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { pqSigningPublicKey: true } });
        expect(ownSignIn.pqSigningPublicKey !== null).toBe(true);
        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: connection!.serverId });
        expect(Boolean(stored && readOwnSignInId(stored.token))).toBe(true);
        account.credentials = { ...account.credentials, token: stored!.token };
    }, { timeout: 30_000 });

    await (Reflect.get(getSyncSingleton(), 'settingsSync') as InvalidateSync).invalidateAndAwait();
}

async function registerPhone(token: string, body: object) {
    const response = await fetch(homeUrl + '/v1/push-tokens', {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
}

it.each(['plain', 'e2ee'] as const)('keeps wakes silent while a computer is focused after upgrading %s settings', async mode => {
    const account = await createAccount(mode);
    // 0.2.28 wrote both the preference and its Expo channel. Mute is the only non-default choice.
    const notifications = {
        ...releasedSettings.notificationsSettingsV1, v: 1,
        pushEnabled: true, ready: true, requestIncludeMessageText: true,
        permissionRequest: true, userActionRequest: true, connectedServiceAccountSwitch: true,
        connectedServiceQuotaBlocked: true, connectedServiceQuotaRecovered: true, foregroundBehavior: 'full',
    } as const;
    const legacy = {
        notificationsSettingsV1: notifications,
        notificationChannelsV1: [deriveExpoPushNotificationChannelFromLegacySettings(notifications)],
    };
    const settings = account.secret ? sealAccountScopedBlobCiphertext({
        kind: 'account_settings', material: { type: 'legacy', secret: account.secret }, payload: legacy, randomBytes: bytes,
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    }) : JSON.stringify({ t: 'plain', v: legacy });
    await db.account.update({ where: { id: account.id }, data: { settings, settingsVersion: 1 } });

    // The released phone registered on its own sign-in before the desktop upgrade.
    const phone = `ExponentPushToken[${randomUUID()}]`;
    await registerPhone(account.phoneSignIn, { token: phone, clientServerUrl: homeUrl });
    await openApp(account);
    expect(readAccountAttentionDeliveryPolicy(storage.getState().settings).mutePhoneWhenComputerFocused).toBe(true);
    expect((await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { settingsVersion: true } })).settingsVersion).toBeGreaterThan(1);

    // A backgrounded phone receives the push while its live socket is paused.
    apiSocket.disconnect({ preserveHttpRequests: true, visibilityPause: true });
    const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: mode } });
    await db.accountSessionFollow.create({ data: {
        accountId: account.id, sessionId: session.id, following: true, followPolicy: JSON.stringify({ preset: 'everything' }),
    } });
    const computer = io(homeUrl, { path: '/v1/updates', transports: ['websocket'], reconnection: false, autoConnect: false,
        auth: { token: account.credentials.token, clientType: 'user-scoped', clientPurpose: 'sync' },
    });
    try {
        await new Promise<void>((resolve, reject) => {
            computer.once('connect', resolve);
            computer.once('connect_error', reject);
            computer.connect();
        });

        for (const [focused, messageSeq] of [[true, 1], [false, 2]] as const) {
            expect(await computer.timeout(10_000).emitWithAck('ui-focus', { computer: true, focused })).toEqual({ ok: true });
            messages.length = 0;
            await submitSessionActivityRemoteAlerts({
                sessionId: session.id,
                event: 'ready',
                committedMessage: { domain: 'session_transcript', seq: messageSeq },
                settledFinished: true,
                finishedOccurrence: { messageSeq },
            });
            const outgoing = messages.filter(message => message.to === phone);
            expect(outgoing).toHaveLength(1);
            const [wake] = outgoing;
            expect(wake).toMatchObject({ _contentAvailable: true, data: { type: 'session_changed', sessionId: session.id } });
            expect(wake.title).toBeUndefined();
            expect(wake.body).toBeUndefined();

            const ready = vi.fn();
            const unsubscribe = subscribeActivityLocalNotifications(event => {
                if (event.kind === 'ready' && event.source === undefined && event.address.sessionId === session.id
                    && event.committedSequence?.sequence === messageSeq) ready();
            });
            try {
                await expect(executeSessionChangedBackgroundWakePayload({
                    payload: wake.data,
                    notifications: { getPresentedNotificationsAsync: async () => [], dismissNotificationAsync: async () => {} },
                })).resolves.toMatchObject({ action: 'reconciled', sessionId: session.id });
                expect.soft(ready, 'local Finished requests from the phone wake').toHaveBeenCalledTimes(focused ? 0 : 1);
            } finally {
                unsubscribe();
            }
            expect.soft(wake.data?.alert, 'focus qualifier on the Expo wake').toBe(focused ? 'muted' : undefined);
        }
    } finally {
        computer.disconnect();
    }
}, timeout);
