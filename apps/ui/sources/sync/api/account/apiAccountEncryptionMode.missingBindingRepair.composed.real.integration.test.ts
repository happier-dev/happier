import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { enrollCreatedAccountPq } from '@/auth/flows/enrollCreatedAccountPq';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { adoptHomeProfile, captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } from '@/sync/domains/server/serverProfiles';
import { parseToken } from '@/utils/auth/parseToken';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { fetchAccountEncryptionCurrentness } from './apiAccountEncryptionMode';

import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { authRoutes } from '../../../../../server/sources/app/api/routes/auth/authRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../../server/sources/storage/db';

installTokenStorageWebPlatformMocks();
installDisconnectedServerSocketBoundary();

const homeId = 'srv_missing_binding_repair';
const homeUrl = 'https://missing-binding-repair.test';
let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let cleanupPlatform: (() => void) | undefined;

beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'missing-binding-repair-', initAuth: true, initEncrypt: true,
        env: {
            AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
            HAPPIER_PUBLIC_SERVER_URL: homeUrl,
            HAPPIER_SERVER_IDENTITY_ID: homeId,
        } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    authRoutes(app);
    accountRoutes(app);
    featuresRoutes(app);
    await app.ready();
});

// The Home's HTTP routes run in process; only the network hop is replaced.
const requestRealHome: NonNullable<Parameters<typeof setRuntimeFetch>[0]> = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== homeUrl) throw new Error('Unexpected Home');
    const result = await app.inject({
        method: (init?.method ?? 'GET') as 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
        url: url.pathname + url.search,
        headers: Object.fromEntries(new Headers(init?.headers)),
        ...(init?.body ? { payload: String(init.body) } : {}),
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(result.headers)) {
        for (const field of Array.isArray(value) ? value : [value]) {
            if (field !== undefined) headers.append(name, String(field));
        }
    }
    if (url.pathname === '/v1/account/encryption/currentness' && result.statusCode === 200) {
        headers.delete('content-length');
        return Response.json({ ...result.json(), laterHomeField: true }, { status: result.statusCode, headers });
    }
    return new Response(result.rawPayload.length > 0 ? new Uint8Array(result.rawPayload) : null, { status: result.statusCode, headers });
};

beforeEach(async () => {
    vi.stubGlobal('window', { location: { origin: 'https://missing-binding-ui.test', hostname: 'missing-binding-ui.test' } });
    const storage = installLocalStorageMock();
    const locks = installWebLockManagerMock();
    const bridge = await loadSyncSingletonForTests();
    cleanupPlatform = () => { bridge.dispose(); locks.restore(); storage.restore(); vi.unstubAllGlobals(); };
    setRuntimeFetch(requestRealHome);
    await adoptHomeProfile({ descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: homeUrl,
        revision: 1, endpoints: [{ kind: 'https', url: homeUrl }] }, source: 'manual', descriptorAuthority: 'current_connection_observation' });
    expect(await setActiveServerAndSwitch({ serverId: homeId, refreshAuth: null })).not.toBe('blocked');
    // The connection owner publishes the address it verified before any request can reach the active Home.
    expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(), leaseId: 'missing-binding-repair',
        runtimeOrigin: homeUrl, carrier: 'https' })).toBe(true);
});

afterAll(async () => {
    cleanupPlatform?.();
    resetRuntimeFetch();
    await app?.close();
    await database?.close();
});

// 0xFA and 0xFB spell '-' in base64url, the alphabet sign-in and restore store on this device.
it.each([
    { encoding: 'base64', fill: 250 },
    { encoding: 'base64url', fill: 251 },
] as const)('repairs a missing Account content binding from the stored $encoding recovery secret', async ({ encoding, fill }) => {
    const secret = new Uint8Array(32).fill(fill);
    const { token } = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
        secret });
    const accountId = parseToken(token);
    // The persisted Account row is the Home's database boundary: it lost its content binding.
    await db.account.update({ where: { id: accountId }, data: { contentPublicKey: null, contentPublicKeySig: null } });
    const credentials = { token, secret: encodeBase64(secret, encoding) };
    await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, credentials);

    await expect(fetchAccountEncryptionCurrentness(credentials)).resolves.toMatchObject({ mode: 'e2ee' });
    expect(await db.account.findUnique({ where: { id: accountId }, select: { contentPublicKey: true } }))
        .toMatchObject({ contentPublicKey: expect.anything() });
});

it('enrolls a newly created Account after reading an additive Home currentness answer', async () => {
    const secret = new Uint8Array(32).fill(252);
    const { token } = await authGetTokenAtEndpoint({
        endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret,
    });
    await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeId }, { token, secret: encodeBase64(secret, 'base64url') });

    await expect(enrollCreatedAccountPq({
        canonicalServerUrl: homeUrl, endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId,
        verifyExistingRecipient: true,
    }, token)).resolves.toBe(true);
    await expect(db.account.findUnique({ where: { id: parseToken(token) }, select: { contentPublicKey: true } }))
        .resolves.toMatchObject({ contentPublicKey: expect.anything() });
});
