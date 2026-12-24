import { randomBytes } from 'node:crypto';
import { createPersistentTokenGenerator } from 'privacy-kit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACP_CATALOG_ROWS_ROUTE_V1, openAcpCatalogContentV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1, openNotificationChannelCatalogContentV1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { deriveSavedSecretImportResourceIdV1, type SavedSecretImportSourceV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { buildMachineContentRootUpgradePathV1 } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION }
    from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { AccountSettingsStoredContentEnvelopeSchema } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveSettingsSecretsKeySetV1, encryptSecretStringV1 } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, openMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { exchangeOpenHomeLegacyCredentialOnce } from '@/auth/flows/legacyHomeCredentialExchange';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { readOwnSignInId } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { readProfileCatalogInContext } from '@/sync/api/account/apiProfileCatalog';
import { readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { createAccountSettingsStoredContentReader } from '@/sync/domains/settings/accountSettingsNormalization';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { storage } from '@/sync/domains/state/storage';
import { getSavedSecretCatalogSnapshot } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { parseToken } from '@/utils/auth/parseToken';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { InvalidateSync } from '@/utils/sessions/sync';
import { readAccountSettingsUpgradeFailure, readRetainedAccountSettingsUpgradeItems } from './accountSettingsUpgradeOpening';

import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { authRoutes } from '../../../../../server/sources/app/api/routes/auth/authRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../../../server/sources/storage/db';

installTokenStorageWebPlatformMocks();
installDisconnectedServerSocketBoundary();

const homeId = 'srv_released_account_upgrade';
const homeUrl = 'https://released-account-upgrade.test';
const promotePath = '/v1/account/saved-secrets/resources/promote';
const timeout = 180_000;
const bytes = (length: number) => new Uint8Array(randomBytes(length));

type Json = Record<string, unknown>;
type Mode = 'plain' | 'e2ee';
type Intercept = (path: string, init: RequestInit | undefined, forward: () => Promise<Response>) => Promise<Response | null>;

let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let device: ReturnType<typeof installLocalStorageMock>;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let intercept: Intercept | null = null;
let releasedSignIns: Awaited<ReturnType<typeof createPersistentTokenGenerator>>;

beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'released-account-upgrade-', initAuth: true, initEncrypt: true, env: {
        AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_AUTH_REQUIRE_KEY_CHALLENGE_V2: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
        HAPPIER_PUBLIC_SERVER_URL: homeUrl, HAPPIER_SERVER_IDENTITY_ID: homeId,
    } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    authRoutes(app);
    accountRoutes(app);
    artifactsRoutes(app);
    featuresRoutes(app);
    await app.ready();
    // The released 0.2 signer: `createToken(accountId)` without a recorded sign-in.
    releasedSignIns = await createPersistentTokenGenerator({ service: 'handy', seed: process.env.HANDY_MASTER_SECRET! });
}, timeout);
beforeEach(() => { device = installLocalStorageMock(); intercept = null; });
afterEach(async () => {
    await connection?.dispose();
    connection = undefined;
    resetRuntimeFetch();
    device.restore();
});
afterAll(async () => { await app?.close(); await database?.close(); });

// The Home's routes, services and database are real; only the network hop is replaced.
const requestHome: NonNullable<Parameters<typeof setRuntimeFetch>[0]> = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== homeUrl) throw new Error('Unexpected Home');
    const forward = async () => {
        const result = await app.inject({ method: (init?.method ?? 'GET') as 'GET', url: url.pathname + url.search,
            headers: Object.fromEntries(new Headers(init?.headers)), ...(init?.body ? { payload: String(init.body) } : {}) });
        return new Response(result.rawPayload.length ? new Uint8Array(result.rawPayload) : null, { status: result.statusCode,
            headers: { 'Content-Type': String(result.headers['content-type'] ?? 'application/json') } });
    };
    return await intercept?.(url.pathname, init, forward) ?? forward();
};

async function createAccount(mode: Mode) {
    if (mode === 'plain') {
        const { id } = await db.account.create({ data: { encryptionMode: 'plain' } });
        return { id, mode, secret: null, credentials: { token: await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user', signIn: 'new' }) } };
    }
    setRuntimeFetch(requestHome);
    const secret = bytes(32);
    const { token } = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret, requireKeyChallengeV2: true });
    const id = parseToken(token);
    // From before the upgrade: no post-quantum key yet, and a 0.2 sign-in the App still has to exchange.
    await db.account.update({ where: { id }, data: { legacySignInsRevoked: false } });
    const credentials = { token: await releasedSignIns.new({ user: id, extras: { tokenEpoch: 0 } }), secret: encodeBase64(secret, 'base64url') };
    return { id, mode, secret, credentials };
}
type TestAccount = Awaited<ReturnType<typeof createAccount>>;

/** A value the way 0.2 stored it in this kind of Account. */
function storedSecret(account: TestAccount, value: string) {
    return account.secret ? { _isSecretValue: true, encryptedValue: encryptSecretStringV1(value,
        deriveSettingsSecretsKeySetV1({ type: 'legacy', secret: account.secret }).writeKey, bytes) } : { _isSecretValue: true, value };
}
/** Limits its server, but not in a way any version can read. */
const unreadableRule = { id: 'broken-rule', serverId: 'ruled-mcp', target: 7 };
const unopenable = { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: Buffer.from(new Uint8Array(60).fill(7)).toString('base64') } };

async function writeVersions(account: TestAccount, versions: readonly Json[]) {
    const stored = versions.map(raw => {
        const content = AccountSettingsStoredContentEnvelopeSchema.parse(account.secret ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            kind: 'account_settings', material: { type: 'legacy', secret: account.secret }, payload: raw, randomBytes: bytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } : { t: 'plain', v: raw });
        return content.t === 'plain' ? JSON.stringify(content) : content.c;
    });
    await db.accountSettingsSnapshot.createMany({ data: stored.slice(0, -1).map((settingsDbValue, index) => ({ accountId: account.id,
        version: index + 1, settingsDbValue, encryptionMode: account.mode, contentKind: account.mode === 'plain' ? 'plain' : 'encrypted' })) });
    await db.account.update({ where: { id: account.id }, data: { settings: stored.at(-1)!, settingsVersion: stored.length } });
}

/** One 0.2 Account over nine Settings versions: every kind appears, changes and goes at its own time, and each has one broken entry. */
function releasedVersions(account: TestAccount): readonly Json[] {
    const token = (value: string) => ({ id: 'token', name: 'Token', kind: 'token', createdAt: 1, updatedAt: value.length, encryptedValue: storedSecret(account, value) });
    const gone = { ...token('gone-secret'), id: 'gone', name: 'Gone' };
    const topics = { ready: true, permissionRequest: true, userActionRequest: true };
    const webhook = (id: string, value: string | null) => ({ v: 1, id, kind: 'webhook', enabled: true, url: `https://${id}.example.test/hook`, topics,
        ...(value ? { signingSecret: storedSecret(account, value) } : {}) });
    const profile = (id: string, environmentVariables: readonly unknown[] = []) => ({ id, name: id, environmentVariables, isBuiltIn: false,
        compatibility: { claude: true, codex: true, gemini: true }, createdAt: 1, updatedAt: 1, version: '1.0.0',
        envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }] });
    const typed = (value: string) => profile('typed', [{ name: 'TOKEN', value, isSecret: true }]);
    const server = (id: string) => ({ id, name: id, transport: 'stdio', stdio: { command: 'echo', args: [] },
        env: { TOKEN: { t: 'savedSecret', secretId: 'token' } }, createdAt: 1, updatedAt: 1 });
    const agent = (id: string) => ({ id, name: id, title: id, command: id, args: [], env: { TOKEN: { t: 'savedSecret', secretId: 'token' } }, createdAt: 1, updatedAt: 1 });
    const mcp = (servers: readonly unknown[], bindings: readonly unknown[] = []) => ({ v: 1, strictMode: true, bindings, servers });
    const voice = (value: string, broken = false) => ({ providerId: 'realtime_elevenlabs', adapters: {
        realtime_elevenlabs: { billingMode: 'byo', byo: { agentId: 'kept-agent', apiKey: storedSecret(account, value) } },
        ...(broken ? { local_direct: { stt: { googleGemini: { apiKey: unopenable } } } } : {}) } });
    const bound = { secretBindingsByProfileId: { work: { TOKEN: 'token' } } };
    const v5 = { ...bound, secrets: [token('token-old'), gone], profiles: [profile('work')],
        notificationChannelsV1: [webhook('signed', 'signing-secret'), webhook('gone-hook', 'gone-signing')], mcpServersSettingsV1: mcp([server('gone-mcp'), server('mcp')]) };
    const v6 = { ...v5, inferenceOpenAIKey: 'inference-secret', voice: voice('voice-old'), profiles: [profile('work'), typed('typed-old')],
        notificationChannelsV1: [webhook('signed', 'signing-secret'), webhook('changed-hook', 'changed-signing-old')] };
    const v7 = { ...v6, secrets: [token('token-secret')], voice: voice('voice-secret'), profiles: [profile('work'), typed('typed-secret')],
        acpCatalogSettingsV1: { v: 2, backends: [agent('gone-agent'), agent('my-agent')] } };
    const v8 = { ...v7, secrets: [token('token-secret'), { ...token(''), id: 'broken-secret', name: 'Broken secret', encryptedValue: unopenable }],
        voice: voice('voice-secret', true), profiles: [profile('work'), typed('typed-secret'), { id: 'broken-profile', name: 'Broken profile', environmentVariables: 'unreadable' }],
        notificationChannelsV1: [webhook('signed', 'signing-secret'), { id: 'broken-hook', kind: 'webhook', url: 'unreadable' },
            webhook('changed-hook', 'changed-signing'), webhook('open-hook', null)],
        mcpServersSettingsV1: mcp([{ id: 'broken-mcp', name: 'Broken MCP', transport: 'unreadable' }, server('mcp'), server('ruled-mcp')], [unreadableRule]),
        acpCatalogSettingsV1: { v: 2, backends: [{ id: 'broken-agent', name: 'Broken Agent', command: 7 }, agent('my-agent')] } };
    return [{ analyticsOptOut: false }, { secrets: [token('token-old')] }, { ...bound, secrets: [token('token-old'), gone], profiles: [profile('work')] },
        { ...bound, secrets: [token('token-old'), gone], profiles: [profile('work')], notificationChannelsV1: [webhook('signed', 'signing-secret')] },
        v5, v6, v7, v8, { ...v8, analyticsOptOut: true }];
}
/** Each converted secret in its last form; the older form of the same secret leaves with it. */
const convertedValues = ['token-secret', 'token-old', 'signing-secret', 'changed-signing"', 'inference-secret', 'voice-secret', 'voice-old', 'typed-secret', 'typed-old'];

/** Opens the App as it starts: the sign-in exchange and the Account's key setup run beside the first Settings read. */
async function startApp(account: TestAccount) {
    connection = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId, accountId: account.id,
        credentials: account.credentials, request: requestHome });
    if (account.mode === 'e2ee') void exchangeOpenHomeLegacyCredentialOnce(account.credentials);
    await getSyncSingleton().awaitBootstrapForegroundAcquisition();
}
async function openApp(account: TestAccount) {
    await startApp(account);
    if (account.mode === 'e2ee') await vi.waitFor(async () => {
        expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).pqSigningPublicKey).not.toBeNull();
        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: connection!.serverId });
        expect(readOwnSignInId(stored!.token)).not.toBeNull();
        account.credentials = { ...account.credentials, token: stored!.token };
    }, { timeout: 30_000 });
    await nextSync();
}
async function closeApp() { await connection?.dispose(); connection = undefined; }
/** The wake every later Settings change uses. */
async function nextSync() { await (Reflect.get(getSyncSingleton(), 'settingsSync') as InvalidateSync).invalidateAndAwait(); }

async function read(account: TestAccount) {
    const scope = { serverId: connection!.serverId, accountId: account.id };
    const context = await captureLazyActionAccountContext(connection!.serverId);
    const { encryption } = getSyncSingleton();
    const reader = createAccountSettingsStoredContentReader(encryption, undefined);
    try {
        const { material } = await resolveAccountScopedStorageContext(context.credentials, { encryption, request: context.request,
            serverId: context.serverId, usage: 'identity' });
        const row = async (path: string) => await (await context.request(path)).json() as { status: string; content: never };
        const [profiles, mcp, acp, hooks] = await Promise.all([readProfileCatalogInContext(context), row(MCP_SERVER_CATALOG_ROWS_ROUTE_V1),
            row(ACP_CATALOG_ROWS_ROUTE_V1), row(NOTIFICATION_CHANNELS_ROUTE_V1)]);
        const open = { mode: account.mode, material };
        const servers = mcp.status === 'present' ? openMcpServerCatalogContentV1({ ...open, content: mcp.content }) : null;
        const agents = acp.status === 'present' ? openAcpCatalogContentV1({ ...open, content: acp.content }) : null;
        const channels = hooks.status === 'present' ? openNotificationChannelCatalogContentV1({ ...open, content: hooks.content }) : null;
        const document = async (path: string) => await (await context.request(path)).json() as { version: number; content: unknown };
        const settings = await document('/v2/account/settings');
        const versions = await db.accountSettingsSnapshot.findMany({ where: { accountId: account.id }, orderBy: { version: 'asc' }, select: { version: true } });
        const openVersion = async (path: string) => (await reader.open({
            content: AccountSettingsStoredContentEnvelopeSchema.parse((await document(path)).content) })).raw as Json;
        const valueOf = async (source: SavedSecretImportSourceV1) => {
            const found = await readSavedSecretReferenceInContext(context, formatSharedSavedSecretRefV1(deriveSavedSecretImportResourceIdV1({ accountId: account.id, source })));
            return found.ok ? found.value : null;
        };
        return {
            settingsVersion: settings.version,
            current: await openVersion('/v2/account/settings'),
            history: await Promise.all(versions.map(({ version }) => openVersion(`/v2/account/settings/history/${version}`))),
            secrets: { rows: await db.savedSecretResource.count({ where: { ownerAccountId: account.id } }),
                token: await valueOf({ kind: 'personal-saved-secret', secretId: 'token' }),
                voice: await valueOf({ kind: 'personal-saved-secret', secretId: 'voice:realtime_elevenlabs:api_key' }),
                typed: await valueOf({ kind: 'profile-environment-variable', profileId: 'typed', envName: 'TOKEN' }),
                inference: await valueOf({ kind: 'legacy-inference-openai-key' }),
                signed: await valueOf({ kind: 'notification-channel-signing-secret', channelId: 'signed' }),
                changed: await valueOf({ kind: 'notification-channel-signing-secret', channelId: 'changed-hook' }) },
            profiles: profiles.status === 'ready' ? profiles.records.map(({ record }) => record.id).sort() : profiles.status,
            servers: servers?.status === 'opened' ? servers.catalog.servers.map(server => server.id) : servers,
            agents: agents?.status === 'opened' ? agents.record.definitions.map(agent => agent.id) : agents,
            channels: channels?.status === 'opened' ? channels.record.channels.map(channel => channel.id) : channels,
            named: [...readRetainedAccountSettingsUpgradeItems(scope).map(item => `${item.kind}:${item.id}`),
                ...(getSavedSecretCatalogSnapshot(scope)?.unreadableOlderSecrets ?? []).map(secret => `secret:${secret.secretId}`)].sort(),
            failure: readAccountSettingsUpgradeFailure(scope),
        };
    } finally { reader.dispose(); context.dispose(); }
}

function expectConverted(result: Awaited<ReturnType<typeof read>>) {
    expect(result).toMatchObject({ failure: null, profiles: ['typed', 'work'], servers: ['mcp'], agents: ['my-agent'], channels: ['signed', 'changed-hook', 'open-hook'],
        secrets: { rows: 6, token: 'token-secret', voice: 'voice-secret', typed: 'typed-secret', inference: 'inference-secret', signed: 'signing-secret', changed: 'changed-signing' },
        named: ['acp:broken-agent', 'mcp:broken-mcp', 'mcp:ruled-mcp', 'notification:broken-hook', 'profile:broken-profile', 'secret:broken-secret', 'voice:voice:google_gemini:api_key'] });
    expect(result.current).toMatchObject({ analyticsOptOut: true, mcpServersStrictMode: true, secrets: [{ id: 'broken-secret' }], profiles: [{ id: 'broken-profile' }],
        notificationChannelsV1: [{ id: 'broken-hook' }], mcpServersSettingsV1: { servers: [{ id: 'broken-mcp' }, { id: 'ruled-mcp' }], bindings: [unreadableRule] }, acpCatalogSettingsV1: { backends: [{ id: 'broken-agent' }] } });
}

describe.each(['plain', 'e2ee'] as const)('opening one rich 0.2 Account at a real Home (%s)', mode => {
    it('moves everything readable once, names each broken entry and leaves no converted secret behind', async () => {
        const account = await createAccount(mode);
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        const first = await read(account);
        expectConverted(first);
        // 0.2 encrypted values are ciphertext inside the document, so what each version still holds is read by entry there.
        const left = [...first.history, first.current];
        if (mode === 'plain') for (const value of convertedValues) expect(JSON.stringify(left).includes(value), value).toBe(false);
        for (const version of left) {
            const ids = (list: unknown) => (Array.isArray(list) ? list : []).map(entry => (entry as { id: string }).id);
            expect(ids(version.secrets)).not.toContain('token');
            expect(ids(version.notificationChannelsV1)).not.toContain('signed');
            expect(version).not.toHaveProperty('inferenceOpenAIKey');
            expect(version).not.toHaveProperty('voice.adapters.realtime_elevenlabs.byo.apiKey');
            expect(JSON.stringify(version.profiles ?? [])).not.toContain('typed-');
        }
        expect(first.history).toHaveLength(10);
        expect(first.history[4]).toMatchObject({ secrets: [{ id: 'gone' }], notificationChannelsV1: [{ id: 'gone-hook' }] });

        await closeApp();
        await openApp(account);
        expect(await read(account)).toEqual(first);
        await closeApp();
        device.restore();
        device = installLocalStorageMock();
        await openApp(account);
        expect(await read(account)).toEqual(first);
    }, timeout);

    it('applies the settings of the Home while the conversion still runs', async () => {
        const account = await createAccount(mode);
        await writeVersions(account, releasedVersions(account));
        const converting = Promise.withResolvers<void>();
        const goOn = Promise.withResolvers<void>();
        intercept = async path => {
            if (path === promotePath) { converting.resolve(); await goOn.promise; }
            return null;
        };
        const opened = openApp(account);
        try {
            await converting.promise;
            expect(storage.getState()).toMatchObject({ settingsVersion: 9, settings: { analyticsOptOut: true } });
        } finally { goOn.resolve(); await opened; }
        expectConverted(await read(account));
    }, timeout);

    it.each([
        ['503 for the conversion', promotePath, 503, false], ['429 for the conversion', promotePath, 429, false],
        ['503 while reading a row', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, 503, false], ['503 while reading the history', '/v2/account/settings/history', 503, false],
        ['lost connection', promotePath, 'throw', false], ['lost answer after the Home committed', promotePath, 'throw', true],
    ] as const)('finishes at the next sync after a %s', async (_name, path, failure, committed) => {
        const account = await createAccount(mode);
        await writeVersions(account, releasedVersions(account));
        let remaining = 1;
        const restarting = vi.fn<Intercept>(async (requested, _init, forward) => {
            if (requested !== path || remaining === 0) return null;
            remaining--;
            if (committed) await forward();
            if (failure === 'throw') throw new TypeError('Failed to fetch');
            return Response.json({ error: 'unavailable' }, { status: failure });
        });
        intercept = restarting;
        await openApp(account);
        expect(remaining).toBe(0);
        await nextSync();
        expectConverted(await read(account));
    }, timeout);
});

describe('the first opening of an encrypted 0.2 Account', () => {
    const setupPath = '/v1/account/encryption';
    const keyRequestPath = buildMachineContentRootUpgradePathV1('waiting-computer');
    const settingsVersion = async (account: TestAccount) => (await db.account.findUniqueOrThrow({ where: { id: account.id } })).settingsVersion;

    /** One computer waits for its key; `deliveries` holds the Settings version it would have read with that key. */
    async function openWithWaitingComputer(answer: Intercept) {
        const account = await createAccount('e2ee');
        await writeVersions(account, releasedVersions(account));
        const deliveries: number[] = [];
        intercept = async (path, init, forward) => {
            if (path === '/v1/account/profile') return Response.json({ ...await (await forward()).json() as Json, pendingMachineContentRootIds: ['waiting-computer'] });
            if (path === keyRequestPath) { deliveries.push(await settingsVersion(account)); return Response.json({}, { status: 409 }); }
            return await answer(path, init, forward);
        };
        await startApp(account);
        return { account, deliveries };
    }

    it.each(['key setup first', 'setup request arrives after the new sign-in', 'sign-in during the key setup'] as const)('converts before a computer gets its key (%s)', async order => {
        const setUp = Promise.withResolvers<void>();
        const signedIn = Promise.withResolvers<void>();
        const { account, deliveries } = await openWithWaitingComputer(async (path, init, forward) => {
            if (path === setupPath && init?.method === 'PATCH') {
                if (order === 'setup request arrives after the new sign-in') await signedIn.promise;
                const answer = await forward();
                if (order === 'sign-in during the key setup') await signedIn.promise;
                if (String(init.body).includes('enroll_pq"')) setUp.resolve();
                return answer;
            }
            if (path === '/v1/auth/challenge' && order === 'key setup first') await setUp.promise;
            if (path === '/v1/auth') { const answer = await forward(); setTimeout(signedIn.resolve, 50); return answer; }
            return null;
        });
        await vi.waitFor(() => expect(deliveries).not.toEqual([]), { timeout: 30_000 });
        // Nothing asked for another sync: the finished setup did.
        expect(deliveries).toEqual([10]);
        expect(readAccountSettingsUpgradeFailure({ serverId: connection!.serverId, accountId: account.id })).toBeNull();
        expectConverted(await read(account));
    }, timeout);

    it.each(['refused', 'offline'] as const)('gives the computers their key and says so when the key setup is %s, then converts at the next opening', async failure => {
        const { account, deliveries } = await openWithWaitingComputer(async (path, init) => {
            if (path !== setupPath || init?.method !== 'PATCH') return null;
            if (failure === 'offline') throw new TypeError('Failed to fetch');
            return Response.json({ error: 'refused' }, { status: 400 });
        });
        await vi.waitFor(() => expect(deliveries).toEqual([9]), { timeout: 30_000 });
        expect(readAccountSettingsUpgradeFailure({ serverId: connection!.serverId, accountId: account.id })).toBe('unavailable');
        const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: connection!.serverId });
        account.credentials = { ...account.credentials, token: stored!.token };
        await closeApp();
        intercept = null;
        await openApp(account);
        expectConverted(await read(account));
    }, timeout);
});

describe('an Account that already has something in 0.3', () => {
    const agent = (id: string, name: string, secretId?: string) => ({ id, name, title: name, capabilities: {}, env: secretId ? { TOKEN: { t: 'savedSecret', secretId } } : {},
        createdAt: 1, updatedAt: 1 });

    const post = async (account: TestAccount, url: string, payload: Json) => {
        const response = await app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${account.credentials.token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
        expect(response.statusCode, response.body).toBe(200);
    };
    const createSecret = (owner: TestAccount, resourceId: string) => post(owner, SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'], {
        resourceId, displayName: 'Shared', kind: 'apiKey', encryptionMode: 'plain', accountGrants: [], teamGrants: [], groupGrants: [],
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: { v: 1, name: 'Shared', kind: 'apiKey', value: 'their-key' } }) });

    it('keeps the own Voice key when another person shared a secret under its id', async () => {
        const account = await createAccount('plain');
        const other = await createAccount('plain');
        const resourceId = deriveSavedSecretImportResourceIdV1({ accountId: account.id, source: { kind: 'personal-saved-secret', secretId: 'voice:realtime_elevenlabs:api_key' } });
        await createSecret(other, resourceId);
        await db.savedSecretAccountGrant.create({ data: { resourceId, accountId: account.id, createdByAccountId: other.id } });
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        const result = await read(account);
        expect(result.current).toHaveProperty('voice.adapters.realtime_elevenlabs.byo.apiKey.value', 'voice-secret');
        expect(JSON.stringify(result.current)).not.toContain(resourceId);
        expect(result.named).toContain('voice:voice:realtime_elevenlabs:api_key');
        expect(result).toMatchObject({ failure: null, secrets: { token: 'token-secret' }, profiles: ['typed', 'work'], servers: ['mcp'], agents: ['my-agent'] });
    }, timeout);

    it('converts when a returning webhook finds its signing secret changed in 0.3', async () => {
        const account = await createAccount('plain');
        await createSecret(account, deriveSavedSecretImportResourceIdV1({ accountId: account.id, source: { kind: 'notification-channel-signing-secret', channelId: 'signed' } }));
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        expect(await read(account)).toMatchObject({ failure: null, channels: ['signed', 'changed-hook', 'open-hook'], secrets: { signed: 'their-key', token: 'token-secret' } });
    }, timeout);

    it.each(['same name', 'unusable secret'] as const)('keeps and names an older custom Agent beside a 0.3 row with %s', async conflict => {
        const account = await createAccount('plain');
        const definition = { ...agent('new-agent', conflict === 'same name' ? 'my-agent' : 'other', conflict === 'same name' ? undefined : formatSharedSavedSecretRefV1('gone-resource')),
            launch: { kind: 'command', command: 'agent', args: [] } };
        if (conflict === 'unusable secret') await createSecret(account, 'gone-resource');
        await post(account, ACP_CATALOG_ROWS_ROUTE_V1, { expectedRevision: 'absent', source: 'fresh', sourceSettingsVersion: 0,
            content: { t: 'plain', v: { v: 1, definitions: [definition] } },
            ...(conflict === 'unusable secret' ? { referencedSavedSecretIds: [formatSharedSavedSecretRefV1('gone-resource')],
                savedSecretRevisions: [{ resourceId: 'gone-resource', expectedRevision: 1 }] } : { referencedSavedSecretIds: [] }) });
        if (conflict === 'unusable secret') await db.savedSecretResource.delete({ where: { id: 'gone-resource' } });
        await writeVersions(account, releasedVersions(account));
        await openApp(account);
        const result = await read(account);
        expect(result.agents).toEqual(['new-agent']);
        expect(result.current).toMatchObject({ acpCatalogSettingsV1: { backends: [{ id: 'broken-agent' }, { id: 'my-agent' }] } });
        expect(result.named).toEqual(expect.arrayContaining(['acp:broken-agent', 'acp:my-agent']));
        expect(result).toMatchObject({ failure: null, secrets: { token: 'token-secret' }, profiles: ['typed', 'work'], servers: ['mcp'] });
    }, timeout);
});
