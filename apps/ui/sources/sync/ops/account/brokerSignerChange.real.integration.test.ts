import 'fake-indexeddb/auto';
// Register the web transport and route presentation mocks before App imports.
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import type { ChooseContinuedBrokerPermissions } from './brokerSignerChange';
import { installAccountSettingsRouteModuleMocks } from '@/__tests__/routes/(app)/settings/accountSettingsRouteTestHelpers';
import { randomBytes, randomUUID } from 'node:crypto';
import { createElement, type ComponentProps, type ReactElement } from 'react';

import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { formatRecoveryKey, parseRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import {
    BROKER_ENTRIES_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    SignedBrokerSignerChangeV1Schema,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { PluginWebhookAccountStatusResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/statusV1';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { StandingPermissionsChoice } from '@/components/settings/account/standingPermissions/chooseStandingPermissions';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';

import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { authRoutes } from '../../../../../server/sources/app/api/routes/auth/authRoutes';
import { automationRoutes } from '../../../../../server/sources/app/api/routes/automations/automationRoutes';
import { changesRoutes } from '../../../../../server/sources/app/api/routes/changes/changesRoutes';
import { connectRoutes } from '../../../../../server/sources/app/api/routes/connect/connectRoutes';
import { registerHomeBrokerRoutes } from '../../../../../server/sources/app/api/routes/deployments/registerHomeBrokerRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { kvRoutes } from '../../../../../server/sources/app/api/routes/kv/kvRoutes';
import { machinesRoutes } from '../../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { pluginDataRoutes } from '../../../../../server/sources/app/api/routes/plugins/data/pluginDataRoutes';
import { sessionRoutes } from '../../../../../server/sources/app/api/routes/session/sessionRoutes';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { auth as serverAuth } from '../../../../../server/sources/app/auth/auth';
import { createBrokerTestDatabase } from '../../../../../server/sources/app/deployments/privateBroker/privateBroker.testFixture';
import { defineBrokerHostedOperation } from '../../../../../server/sources/app/deployments/privateBroker/privateBrokerJobs';
import { createPrivateDeploymentBroker } from '../../../../../server/sources/app/deployments/privateBroker/privateDeploymentBroker';
import { db } from '../../../../../server/sources/storage/db';
import { createDatabaseIntegrationHarness } from '../../../../../server/sources/testkit/databaseIntegrationHarness';
import type { LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';

// Device layout is external to this renderer; keep the canonical list adapter real.
vi.mock('@legendapp/list/react-native', async importOriginal => (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
    original: await importOriginal<Record<string, unknown>>(), renderItemLimit: 4 }).module);
installTokenStorageWebPlatformMocks();
installAccountSettingsRouteModuleMocks();
const browser = await (await import('@/dev/testkit/harness/browserRuntimeHarness')).installBrowserRuntimeForTests({
    url: 'https://signer-change.test', onNavigate: () => {},
});
await (await import('@/dev/testkit/harness/authRouteRuntimeHarness')).initializeAuthRouteRuntimeForTests();
const { configureConnectedServerSocketBoundaryWithoutInitialCurrentness, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } =
    await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
const { enrollCreatedAccountPq } = await import('@/auth/flows/enrollCreatedAccountPq');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { finishLaunchCurtain } = await import('@/boot/launchCurtain');
const { prepareAccountRecoveryKeyRotation } = await import('@/components/settings/account/prepareAccountRecoveryKeyRotation');
const { chooseStandingPermissions } = await import('@/components/settings/account/standingPermissions/chooseStandingPermissions');
const { PausedPermissionsSection } = await import('@/components/settings/account/standingPermissions/PausedPermissionsSection');
const { PluginWebhookAdministrationScreen } = await import('@/components/settings/plugins/webhooks/PluginWebhookAdministrationScreen');
const { readPresentationNotices } = await import('@/components/sessions/presentation/presentationNotices');
const { Modal } = await import('@/modal');
const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
const { storage } = await import('@/sync/domains/state/storage');
const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal, prepareInstalledScopedBrokerPress } = await import('@/sync/ops/actions/actionAccountAutomationArming');
const { prepareInstalledBrokerPermission } = await import('@/sync/ops/actions/actionBrokerSchedulePermission');
const { createUiConnectedServiceAction } = await import('@/sync/ops/actions/connectedServiceActionDeps');
const { createUiConnectedAccountBroker } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
const { createUiConnectedAccountCredentialPersistence } = await import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence');
const appConfig = await import('@/sync/runtime/appConfig');
const { t } = await import('@/text');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { allowPausedBrokerPermissions, bindSwitchBroker, readBrokerHoldings, readPausedBrokerPermissions } = await import('./brokerSignerChange');
const { convertAccountEncryptionMode } = await import('./convertAccountEncryptionMode');

const homeUrl = 'https://signer-change.test';
const homeId = 'srv_signer_change';
const serviceUrl = 'https://private-service.test';
const submitToken = 'fixture-submit-token-0123456789abcdef';
const brokerId = 'signer-change-service';
const proofLifetimeMs = 55_000;
const everyMs = 3_600_000;
const pluginId = 'test.signer-change';
const readAction = formatQualifiedPluginActionId({ pluginId, localId: 'read' });
const reportAction = formatQualifiedPluginActionId({ pluginId, localId: 'report' });

let database: Pick<LightSqliteHarness, 'close' | 'resetEnv'>;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let restoreExecutor: (() => void) | undefined;

beforeAll(async () => {
    restoreExecutor = await installRealActionExecutorModuleLoader();
    finishLaunchCurtain();
    database = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-signer-change-', initAuth: true, initEncrypt: true, initFiles: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee', HAPPIER_PUBLIC_SERVER_URL: homeUrl, HAPPIER_SERVER_IDENTITY_ID: homeId,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: serviceUrl, HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken } });
    app = createAuthenticatedTestApp({ authentication: 'real', bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    for (const register of [authRoutes, featuresRoutes, accountRoutes, automationRoutes, connectRoutes, artifactsRoutes, changesRoutes,
        kvRoutes, pluginDataRoutes, machinesRoutes, sessionRoutes, registerHomeBrokerRoutes]) register(app);
    await app.ready();
});
afterAll(async () => { restoreExecutor?.(); await app?.close(); await database?.close(); browser.restore(); });

async function homeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input));
    const payload = init?.body instanceof Blob ? Buffer.from(await init.body.arrayBuffer()) : init?.body?.toString();
    const result = await app.inject({ method: (init?.method ?? 'GET') as 'GET', url: url.pathname + url.search,
        headers: Object.fromEntries(new Headers(init?.headers)), ...(payload === undefined ? {} : { payload }) });
    const contentType = result.headers['content-type'];
    return new Response([204, 205, 304].includes(result.statusCode) ? null : new Uint8Array(result.rawPayload),
        { status: result.statusCode, headers: typeof contentType === 'string' ? { 'Content-Type': contentType } : undefined });
}

type Mode = 'e2ee' | 'plain';

/** One person with encryption on, one connected sign-in and two standing permissions, all kept by the real service. */
async function withPerson(run: (person: Awaited<ReturnType<typeof createPerson>>) => Promise<void>): Promise<void> {
    browser.activate();
    vi.stubGlobal('location', new URL('http://tauri.localhost/'));
    const device = createDesktopSecureStorageBoundary();
    vi.stubGlobal('__TAURI_INTERNALS__', device);
    setRuntimeFetch(homeFetch);
    const closing: (() => unknown)[] = [];
    try {
        await run(await createPerson(device.values, close => closing.push(close)));
    } finally {
        for (const close of closing.reverse()) await close();
        vi.unstubAllGlobals();
    }
}

async function createPerson(deviceStorage: Map<string, string>, onClose: (close: () => unknown) => void) {
    const recipient = await createXWingDraft11Recipient(randomBytes(32));
    const keyId = 'signer-change-key';
    const wrappingKey = { keyId, publicKey: encodeBase64(recipient.publicKey, 'base64url') };
    const pin = { v: 1 as const, homeId, homeOrigin: homeUrl, brokerId, wrappingKey, callbackUrl: 'https://service.test/v1/broker/oauth/callback',
        appCallbackUrl: 'https://app.test/oauth/connected-account/callback', proofLifetimeMs };
    const config = vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
    onClose(() => config.mockRestore());

    const serviceDb = await createBrokerTestDatabase();
    onClose(() => serviceDb.close());
    const reports: string[] = [];
    const start = (restoredAt?: number) => createPrivateDeploymentBroker({
        databaseUrl: serviceDb.url, brokerId, key: { keyId, publicKey: recipient.publicKey, privateKey: recipient.secretKey },
        proofLifetimeMs, restoredAt, submissionTokens: [{ homeId, token: submitToken }], resolveProviderAddresses: async () => ['1.1.1.1'],
        hostedContributions: [{ pluginId, operations: [defineBrokerHostedOperation({
            id: 'read', actionId: readAction, inputSchema: z.strictObject({}), effect: 'read', authenticationModeIds: { fixture: ['token'] },
            async run({ credentials }) { return credentials.map(entry => entry.grant); },
        }), defineBrokerHostedOperation({
            id: 'report', actionId: reportAction, inputSchema: z.strictObject({ text: z.string() }), effect: 'write',
            supportsRepeatingSchedule: true, authenticationModeIds: { fixture: ['token'] },
            async run({ input }) { reports.push(input.text); return input.text; },
        })], readCredentialLifecycle: () => ({
            async materialize({ credentialValues }) { return credentialValues.label ?? ''; },
            async refresh() { return { status: 'connected' }; },
        }) }],
    });
    const service = { running: await start(), connection: 'open' as 'open' | 'down' | 'answerLost', refusal: null as string | null, changes: 0,
        async restore() { await service.running.close(); service.running = await start(Date.now() + 120_000); } };
    const forwardedChanges: { signature: string; status: number; replyLost: boolean }[] = [];
    onClose(() => service.running.close());
    const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
        const url = new URL(String(target));
        expect(url.origin).toBe(serviceUrl);
        const change = String(init?.body).startsWith('{"signerChange"');
        if (change) service.changes += 1;
        if (service.connection === 'down') throw new TypeError('fetch failed');
        if (service.refusal) return Response.json({ ok: false, errorCode: service.refusal, error: service.refusal }, { status: 403 });
        const answer = await service.running.app.inject({ method: 'POST', url: url.pathname,
            headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
        if (change) {
            const sent = SignedBrokerSignerChangeV1Schema.parse(JSON.parse(String(init?.body)).signerChange);
            forwardedChanges.push({ signature: sent.signature, status: answer.statusCode, replyLost: service.connection === 'answerLost' });
        }
        if (service.connection === 'answerLost' && change) throw new TypeError('fetch failed');
        return new Response(answer.body, { status: answer.statusCode });
    });
    onClose(() => relay.mockRestore());

    const secret = randomBytes(32);
    const { token } = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret });
    const principal = await serverAuth.verifyToken(token);
    if (!principal) throw new Error('Expected an Account');
    const accountId = principal.userId;
    let mode: Mode = 'e2ee';
    let credentials: AuthCredentials = { token, secret: encodeBase64(secret, 'base64url') };
    const open = (next: AuthCredentials) => restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeId, accountId,
        credentials: next, request: homeFetch, configureSocket: configureConnectedServerSocketBoundaryWithoutInitialCurrentness });
    let signedIn = await open(credentials);
    onClose(() => signedIn.dispose());
    storage.setState({ isDataReady: true });
    expect(await enrollCreatedAccountPq({ endpointUrl: homeUrl, canonicalServerUrl: homeUrl, serverId: signedIn.serverId,
        serverIdentityId: homeId }, token)).toBe(true);

    const request = () => createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: signedIn.serverId, credentials });
    const post = async (path: string, body: object, send = request()) => {
        const response = await send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
            { retry: 'none' });
        return await response.json() as Record<string, unknown>;
    };
    const authority = (signing: Readonly<{ mode: Mode; credentials: AuthCredentials }> = { mode, credentials }) =>
        ({ homeId, accountId, encryptionMode: signing.mode, isCurrent: () => true, credentials: signing.credentials });
    const enrolled = await prepareInstalledBrokerEntry(authority(), { brokerId, wrappingKey,
        entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
            ref: { service: { pluginId, localId: 'fixture' }, accountId: 'connected-sign-in' } },
        secret: { credentialValues: { label: 'sign-in works' }, configurationValues: {} } });
    if (!enrolled) throw new Error('Expected the connected sign-in');
    let connected = enrolled;
    expect(await post(HOME_BROKER_ENTRIES_PATH_V1, connected.enrollment)).toMatchObject({ ok: true });
    const startsAt = Math.ceil(Date.now() / everyMs) * everyMs;
    const allow = async (text: string) => {
        const permission = await prepareInstalledBrokerPermission(authority(), { brokerId, wrappingKey, entries: [connected],
            actionId: reportAction, input: { text }, startsAt, endsAt: Number.MAX_SAFE_INTEGER,
            subject: { kind: 'schedule', automationId: `automation-${text}`, triggerId: AutomationTriggerIdSchema.parse(randomUUID()), triggerRevision: 1,
                schedule: { kind: 'interval', everyMs, scheduleExpr: null, timezone: null } } });
        if (!permission) throw new Error('Expected the standing permission');
        expect(await post(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment)).toMatchObject({ ok: true });
        return { text, ref: permission.ref, digest: permission.ref.permissionDigest };
    };
    const weekly = await allow('weekly');
    const daily = await allow('daily');

    let occurrence = 0;
    return {
        /** A webhook whose events may start one of the person's Workflows. */
        async allowWebhook(endpointId: string) {
            const endpoint = { routeId: randomUUID(), endpointId, endpointRevision: 1 };
            const verifier = await prepareInstalledBrokerEntry(authority(), { brokerId, wrappingKey,
                entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'webhook', destination: null,
                    settings: { webhookVerifier: { ...endpoint, kind: 'standard_webhooks_v1' } },
                    ref: { service: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 }, accountId: endpointId } },
                secret: { signingSecret: `whsec_${randomBytes(32).toString('base64')}` } });
            if (!verifier) throw new Error('Expected the webhook sign-in');
            // The service's own paths: the webhook's row on this Home isn't part of the question.
            const keep = async (url: string, payload: object) => expect((await service.running.app.inject({ method: 'POST', url, payload,
                headers: { Authorization: `Bearer ${submitToken}` } })).json()).toMatchObject({ ok: true });
            await keep(BROKER_ENTRIES_PATH_V1, verifier.enrollment);
            const trigger = { automationId: 'automation-webhook', triggerId: AutomationTriggerIdSchema.parse(randomUUID()), triggerRevision: 1 };
            const permission = await prepareInstalledBrokerPermission(authority(), { brokerId, wrappingKey, entries: [verifier],
                actionId: WORKFLOW_RUN_START_ACTION_ID_V1, target: trigger,
                event: { verifierEntryDigest: verifier.entryDigest, endpoint, events: ['issues.opened'], filter: {}, trigger } });
            if (!permission) throw new Error('Expected the webhook permission');
            await keep(BROKER_PERMISSIONS_PATH_V1, permission.enrollment);
        },
        /** As on the person's second computer, which has the sign-in and no private service key. */
        forgetPlainSigner() {
            for (const key of deviceStorage.keys()) if (key.includes('private-data-view-signer')) deviceStorage.delete(key);
        },
        accountId, service, forwardedChanges, weekly, daily, backup: formatRecoveryKey(secret), post, request,
        get credentials() { return credentials; }, get serverId() { return signedIn.serverId; }, get mode() { return mode; },
        broker: (send = request(), bearer = credentials.token) => {
            const broker = bindSwitchBroker({ kind: 'bound', pin, cloud: false }, { request: send, token: bearer });
            if (!broker) throw new Error('Expected the service');
            return broker;
        },
        authority,
        column: async () => (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { brokerSignerChange: true } })).brokerSignerChange,
        get connected() { return connected; },
        /** The same device after a new recovery key. */
        async signInWith(next: AuthCredentials) {
            credentials = next;
            await signedIn.dispose();
            signedIn = await open(next);
            storage.setState({ isDataReady: true });
        },
        /** Uses the connected sign-in with the current or a former key. */
        async use(signing?: Parameters<typeof authority>[0], send = request(), entryDigest = connected.entryDigest) {
            const press = await prepareInstalledScopedBrokerPress(authority(signing), { brokerId, proofLifetimeMs, actionId: readAction, input: {},
                entryDigest });
            return press ? await post(HOME_BROKER_JOBS_PATH_V1, press, send) : null;
        },
        /** What Remove sends, signed with the given key. */
        async remove(signing?: Parameters<typeof authority>[0], send = request()) {
            const withdrawal = await prepareInstalledBrokerWithdrawal(authority(signing), { entry: connected, brokerId, proofLifetimeMs, wrappingKey });
            return withdrawal ? await post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal, send) : null;
        },
        /** What Connect again sends, signed with the given key. */
        async connectAgain(signing?: Parameters<typeof authority>[0], send = request()) {
            const next = await prepareInstalledBrokerEntry(authority(signing), { brokerId, wrappingKey,
                entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                    ref: connected.signedEntry.entry.ref, replaces: connected.entryDigest },
                secret: { credentialValues: { label: 'connected again' }, configurationValues: {} } });
            if (!next) return null;
            const answer = await post(HOME_BROKER_ENTRIES_PATH_V1, next.enrollment, send);
            if (answer.ok) connected = next;
            return answer;
        },
        /** The next scheduled report, sent through the Home. */
        async report({ text, ref }: typeof weekly, send = request()) {
            const scheduledFor = startsAt + everyMs * occurrence++;
            const clock = vi.spyOn(Date, 'now').mockReturnValue(scheduledFor);
            try {
                return await post(HOME_BROKER_JOBS_PATH_V1, { occurrence: { v: 1, brokerId, homeId, ownerAccountId: accountId, kind: 'schedule',
                    permission: ref, actionId: reportAction, scheduledFor }, input: { text } }, send);
            } finally { clock.mockRestore(); }
        },
        /** The real switch of Settings. `continues` is what the person leaves on. */
        async turnEncryption(to: 'on' | 'off', continues: readonly Readonly<{ digest: string }>[] | null | ChooseContinuedBrokerPermissions, beforeCommit?: () => unknown) {
            const toMode = to === 'on' ? 'e2ee' as const : 'plain' as const;
            const show = vi.mocked(Modal.show);
            const originalShow = show.getMockImplementation();
            show.mockImplementation(shown => {
                const { props } = shown;
                if (props && typeof props === 'object' && 'onEntered' in props && typeof props.onEntered === 'function') {
                    const enter = props.onEntered;
                    queueMicrotask(() => enter({ secret: secret.slice() }));
                }
                return 'recovery-entered';
            });
            try {
                const result = await convertAccountEncryptionMode({ credentials, accountEncryptionMode: mode, toMode,
                    settingsScope: { serverId: signedIn.serverId, accountId }, admitSettings: async () => {},
                    profile: { connectedServicesV2: [], connectedAccountsV4: [], linkedProviders: [] },
                    chooseBrokerPermissions: async permissions => {
                        await beforeCommit?.();
                        if (typeof continues === 'function') return await continues(permissions);
                        return continues && continues.map(({ digest }) => digest);
                    },
                    persistCredentials: async next => {
                        const written = await TokenStorage.setCredentialsForServerUrlWithRollback(homeUrl, { serverId: signedIn.serverId }, next);
                        if (!written) throw new Error('Could not keep the sign-in');
                        return { kind: 'completed' };
                    } });
                const former = { mode, credentials };
                const stored = await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId: signedIn.serverId });
                if (!stored) throw new Error('Expected the sign-in after the switch');
                mode = toMode;
                credentials = stored;
                await signedIn.dispose();
                signedIn = await open(credentials);
                storage.setState({ isDataReady: true });
                return { result, former };
            } finally {
                if (originalShow) show.mockImplementation(originalShow); else show.mockReset();
            }
        },
    };
}

it('keeps the connected sign-in through off, on and off, and a permission left out stays paused until it is allowed again', async () => {
    await withPerson(async person => {
        const { weekly, daily } = person;
        expect(await person.use()).toMatchObject({ ok: true, result: ['sign-in works'] });
        for (const to of ['off', 'on', 'off'] as const) {
            const { result, former } = await person.turnEncryption(to, [weekly]);
            expect(result, to).toEqual({ mode: person.mode, brokerSignerChange: { status: 'delivered', reconnect: [] } });
            expect(await person.column(), to).toBeNull();
            expect(await person.use(), to).toMatchObject({ ok: true, result: ['sign-in works'] });
            if (former.mode === 'e2ee') {
                expect(await person.use(former), to).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            }
            expect(await person.report(weekly), to).toMatchObject({ ok: true, result: 'weekly' });
            expect(await person.report(daily), to).toMatchObject({ ok: false, errorCode: 'broker_permission_unconfirmed' });
        }
        const account = await captureLazyActionAccountContext(person.serverId);
        try {
            const paused = await readPausedBrokerPermissions(account);
            expect(paused.map(({ permissionDigest }) => permissionDigest)).toEqual([daily.digest]);
            expect(await allowPausedBrokerPermissions(account, [daily.digest])).toEqual([daily.digest]);
            expect(await readPausedBrokerPermissions(account)).toEqual([]);
        } finally { account.dispose(); }
        expect(await person.report(daily)).toMatchObject({ ok: true, result: 'daily' });
    });
});

async function readPaused(serverId: string) {
    const account = await captureLazyActionAccountContext(serverId);
    try { return await readPausedBrokerPermissions(account); } finally { account.dispose(); }
}

type ChoiceSheet = Parameters<typeof Modal.show<typeof StandingPermissionsChoice>>[0];

/** Opens the list the person gets, lets them change it, and presses one of its two buttons. */
async function answerList(permissions: Parameters<ChooseContinuedBrokerPermissions>[0], button: 'continue' | 'cancel',
    change: (list: Awaited<ReturnType<typeof renderScreen>>) => Promise<void> = async () => {}) {
    let sheet: ChoiceSheet | undefined;
    vi.mocked(Modal.show).mockImplementationOnce(config => { sheet = config as ChoiceSheet; return 'list'; });
    const answer = chooseStandingPermissions({ permissions, signIns: new Map(), lifetime: null });
    if (!sheet?.props) throw new Error('Expected the list');
    let footer: ReactElement | undefined;
    const props: ComponentProps<typeof StandingPermissionsChoice> = { ...sheet.props, onClose: () => {},
        setChrome: chrome => { if (chrome?.kind === 'card') footer = chrome.footer as ReactElement; } };
    const list = await renderScreen(createElement(sheet.component, props));
    await change(list);
    if (!footer) throw new Error('Expected the buttons');
    const buttons = await renderScreen(footer);
    await buttons.pressByTestIdAsync(`standing-permissions-${button}`);
    await buttons.unmount();
    await list.unmount();
    return await answer;
}

it('lets the person untick what shall not go on, and shows it as paused until they allow it again', async () => {
    await withPerson(async person => {
        const { weekly, daily } = person;
        await person.turnEncryption('off', permissions => answerList(permissions, 'continue', async list => {
            const isOn = (digest: string) => list.findByTestId(`standing-permission:${digest}`)?.props.accessibilityState?.checked;
            // What works today goes on unless the person says otherwise.
            expect([isOn(weekly.digest), isOn(daily.digest)]).toEqual([true, true]);
            await list.pressByTestIdAsync(`standing-permission:${daily.digest}`);
            expect([isOn(weekly.digest), isOn(daily.digest)]).toEqual([true, false]);
        }));
        expect(await person.report(weekly)).toMatchObject({ ok: true });
        expect(await person.report(daily)).toMatchObject({ ok: false, errorCode: 'broker_permission_unconfirmed' });

        const security = await renderScreen(createElement(PausedPermissionsSection));
        try {
            const row = `settings-account-paused-permission:${daily.digest}`;
            await vi.waitFor(() => expect(security.findByTestId(row)).not.toBeNull());
            expect(security.findByTestId(`settings-account-paused-permission:${weekly.digest}`)).toBeNull();
            await security.pressByTestIdAsync(`${row}:allow`);
            await vi.waitFor(() => expect(security.findByTestId(row)).toBeNull());
            expect(await person.report(daily)).toMatchObject({ ok: true, result: 'daily' });
        } finally { await security.unmount(); standardCleanup(); }
    });
});

it('says at the webhook itself that its events are paused, until the person allows them again', async () => {
    await withPerson(async person => {
        const [pausedId, otherId] = ['wh_ep_AAECAwQFBgcICQoLDA0ODw', 'wh_ep_AQECAwQFBgcICQoLDA0ODw'] as const;
        await person.allowWebhook(pausedId);
        await person.turnEncryption('off', []);
        const contribution = { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 };
        const status = PluginWebhookAccountStatusResultV1Schema.parse({ nextEndpointCursor: null, deadLetters: [],
            endpoints: [pausedId, otherId].map(webhookEndpointId => ({ webhookEndpointId, revision: 1, contribution, sourceInstanceId: 'source-1',
                targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: contribution.pluginId },
                routing: 'accountEndpoint', readiness: 'ready', targetStatus: 'current', createdAt: 1,
                publicUrl: 'https://signer-change.test/v1/plugins/webhooks/opaque',
                queue: { queued: 0, retrying: 0, claimed: 0, deadLetter: 0, oldestPendingAtMs: null } })) });
        const unused = async () => { throw new Error('Only the status is read here'); };
        const screen = await renderScreen(createElement(PluginWebhookAdministrationScreen, {
            client: { readStatus: async () => status, executeAction: unused, replayDelivery: unused, discardDelivery: unused } }));
        try {
            const allowAgain = (id: string) => screen.findByTestId(`settings.plugins.webhooks.endpoint.${id}.allowAgain`);
            await vi.waitFor(() => expect(allowAgain(pausedId)).not.toBeNull());
            expect(allowAgain(otherId)).toBeNull();
            await screen.pressByTestIdAsync(`settings.plugins.webhooks.endpoint.${pausedId}.allowAgain`);
            await vi.waitFor(() => expect(allowAgain(pausedId)).toBeNull());
            const left = await readPaused(person.serverId);
            expect(left).toHaveLength(2);
            expect(left.some(({ permission }) => permission.subject.kind === 'event')).toBe(false);
        } finally { await screen.unmount(); standardCleanup(); }
    });
});

it('starts what was paused before unticked, and Cancel changes nothing', async () => {
    await withPerson(async person => {
        const { weekly, daily } = person;
        await person.turnEncryption('off', [weekly]);
        const sent = person.service.changes;
        const { result } = await person.turnEncryption('on', permissions => answerList(permissions, 'cancel', async list => {
            expect(list.findByTestId(`standing-permission:${weekly.digest}`)?.props.accessibilityState?.checked).toBe(true);
            expect(list.findByTestId(`standing-permission:${daily.digest}`)?.props.accessibilityState?.checked).toBe(false);
        }));
        expect(result).toBeNull();
        expect(person.service.changes).toBe(sent);
        const permissions = await readPaused(person.serverId);
        expect(permissions).toHaveLength(1);
        // Something that is paused anyway and can only be set up again leaves nothing to choose.
        vi.mocked(Modal.show).mockClear();
        expect(await chooseStandingPermissions({ signIns: new Map(), lifetime: null,
            permissions: permissions.map(permission => ({ ...permission, paused: true, confirmable: false })) })).toEqual([]);
        expect(Modal.show).not.toHaveBeenCalled();
    });
});

it('says in Account security that the last key change is still on its way', async () => {
    await withPerson(async person => {
        await person.turnEncryption('off', [person.weekly, person.daily], () => { person.service.connection = 'down'; });
        const security = await renderScreen(createElement(PausedPermissionsSection));
        try {
            await vi.waitFor(() => expect(security.findByTestId('settings-account-key-change-waiting')).not.toBeNull());
            expect(security.findByTestId('settings-account-paused-permissions')).toBeNull();
        } finally { await security.unmount(); }
        // The next look is a request of this Account, so the change arrives and there is nothing left to say.
        person.service.connection = 'open';
        expect(await person.use()).toMatchObject({ ok: true });
        standardCleanup();
    });
});

it.each(['down', 'answerLost'] as const)('delivers the pending change when the service returns from %s', async connection => {
    await withPerson(async person => {
        const { service, weekly } = person;
        const { result } = await person.turnEncryption('off', [weekly], () => { service.connection = connection; });
        expect(result).toEqual({ mode: 'plain', brokerSignerChange: { status: 'undelivered' } });
        const waiting = z.tuple([SignedBrokerSignerChangeV1Schema]).parse(await person.column())[0];
        expect(person.forwardedChanges.some(change => change.signature === waiting.signature && change.replyLost))
            .toBe(connection === 'answerLost');
        expect(await fetchAccountEncryptionCurrentness(person.credentials, { request: person.request() }))
            .toMatchObject({ mode: 'plain', brokerSignerChangeUndelivered: true });

        // While the service still can't be asked, a second switch would strand what the first one promised.
        service.connection = 'down';
        await expect(person.turnEncryption('on', [weekly])).rejects.toMatchObject({ code: expect.stringMatching(/^broker_/) });
        expect((await db.account.findUniqueOrThrow({ where: { id: person.accountId } })).encryptionMode).toBe('plain');

        service.connection = 'open';
        expect(await person.use()).toMatchObject({ ok: true, result: ['sign-in works'] });
        expect(person.forwardedChanges.some(change => change.signature === waiting.signature && change.status === 200 && !change.replyLost))
            .toBe(true);
        expect(await person.column()).toBeNull();
        expect(await person.use()).toMatchObject({ ok: true });
        expect(await person.column()).toBeNull();
        expect(await person.report(weekly)).toMatchObject({ ok: true, result: 'weekly' });
        expect((await fetchAccountEncryptionCurrentness(person.credentials, { request: person.request() })).brokerSignerChangeUndelivered)
            .not.toBe(true);
    });
});

it('can switch again on a Home whose private service was taken away, and the returning service still ends the former key', async () => {
    await withPerson(async person => {
        const { service, weekly } = person;
        const { former } = await person.turnEncryption('off', [], () => { service.connection = 'down'; });
        const waiting = await person.column();
        expect(waiting).not.toBeNull();

        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', '');
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', '');
        const installed = vi.mocked(appConfig.loadAppConfig);
        const withService = installed.getMockImplementation();
        installed.mockReturnValue({});
        try {
            expect((await person.turnEncryption('on', [])).result).toMatchObject({ mode: 'e2ee' });
            expect(await person.column()).toEqual(waiting);
        } finally {
            vi.unstubAllEnvs();
            if (withService) installed.mockImplementation(withService);
        }

        service.connection = 'open';
        await person.use();
        expect(await person.column()).toBeNull();
        expect(await person.use(former)).toMatchObject({ ok: false });
        expect(await person.report(weekly)).toMatchObject({ ok: false });
    });
});

it('leaves everything as it was when the person stops at the list', async () => {
    await withPerson(async person => {
        const { service, weekly, daily } = person;
        const { result } = await person.turnEncryption('off', null);
        expect(result).toBeNull();
        expect((await db.account.findUniqueOrThrow({ where: { id: person.accountId } })).encryptionMode).toBe('e2ee');
        expect(service.changes).toBe(0);
        for (const report of [weekly, daily]) expect(await person.report(report)).toMatchObject({ ok: true, result: report.text });
    });
});

it('reports the refusal of a service that was set back, and keeps nothing waiting', async () => {
    await withPerson(async person => {
        const { result } = await person.turnEncryption('off', [person.weekly], () => person.service.restore());
        expect(result).toEqual({ mode: 'plain', brokerSignerChange: { status: 'refused', reason: expect.stringMatching(/^broker_/) } });
        expect(await person.column()).toBeNull();
        const sent = person.service.changes;
        expect(await person.use()).toMatchObject({ ok: false });
        expect(person.service.changes).toBe(sent);
    });
});

it('moves nothing from a device without the former key and says so', async () => {
    await withPerson(async person => {
        await person.turnEncryption('off', [person.weekly]);
        person.forgetPlainSigner();
        const sent = person.service.changes;
        const { result } = await person.turnEncryption('on', [person.weekly]);
        expect(result).toEqual({ mode: 'e2ee', brokerSignerChange: { status: 'formerKeyElsewhere' } });
        expect(person.service.changes).toBe(sent);
        expect(await person.use()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
    });
});

it('hands everything over to a new recovery key, and asks before one that the service won\'t hear of', async () => {
    await withPerson(async person => {
        const { service, weekly, daily, accountId } = person;
        const prepare = (currentBackup: string, options: Partial<Parameters<typeof prepareAccountRecoveryKeyRotation>[0]> = {}) =>
            prepareAccountRecoveryKeyRotation({ request: person.request(), accountId, homeId, homeOrigin: homeUrl, currentBackup, password: null,
                broker: person.broker(), chooseBrokerPermissions: async () => [weekly.digest], ...options });
        service.connection = 'down';
        await expect(prepare(person.backup)).rejects.toMatchObject({ code: 'broker_signer_change_undelivered' });
        service.connection = 'open';
        const prepared = await prepare(person.backup);
        expect(await prepared.commit()).toEqual({ status: 'delivered', reconnect: [] });
        expect(await person.column()).toBeNull();

        const signIn = async (backup: string) => {
            const recovery = parseRecoveryKey(backup);
            if (!recovery.ok || !recovery.locator) throw new Error('Expected the new recovery key');
            const bearer = await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret: recovery.bytes,
                locator: recovery.locator, expectedAccountId: accountId, requireExistingAccount: true });
            const request = createServerFetchAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, credentials: bearer });
            return { request, broker: person.broker(request, bearer.token), seed: deriveAccountSigningSeedV2(recovery.bytes), currentBackup: backup };
        };
        const next = await signIn(prepared.backup);
        expect(await person.report(weekly, next.request)).toMatchObject({ ok: true, result: 'weekly' });
        expect(await person.report(daily, next.request)).toMatchObject({ ok: false, errorCode: 'broker_permission_unconfirmed' });
        const held = await readBrokerHoldings(next.broker, accountId, next.seed);
        expect(held.permissions.map(({ permissionDigest, paused }) => ({ permissionDigest, paused })))
            .toEqual(expect.arrayContaining([{ permissionDigest: weekly.digest, paused: false }, { permissionDigest: daily.digest, paused: true }]));

        // A change is still on its way: the person decides whether one more follows it.
        const second = await prepare(next.currentBackup, next);
        service.connection = 'down';
        expect(await second.commit()).toEqual({ status: 'undelivered' });
        const later = await signIn(second.backup);
        await expect(prepare(second.backup, { ...later, continueWithoutBroker: async () => false }))
            .rejects.toMatchObject({ code: 'broker_signer_change_undelivered' });
        expect(await person.column()).toHaveLength(1);
    });
});

async function replaceKeysUnheard(person: Awaited<ReturnType<typeof createPerson>>, keys: number) {
    const former: { mode: 'e2ee'; credentials: AuthCredentials }[] = [];
    person.service.connection = 'down';
    let backup = person.backup;
    for (let made = 1; made <= keys; made += 1) {
        const prepared = await prepareAccountRecoveryKeyRotation({ request: person.request(), accountId: person.accountId, homeId, homeOrigin: homeUrl,
            currentBackup: backup, password: null, broker: person.broker(), continueWithoutBroker: async () => true });
        expect(await prepared.commit()).toEqual({ status: 'undelivered' });
        expect(await person.column()).toHaveLength(made);
        backup = prepared.backup;
        const recovery = parseRecoveryKey(backup);
        if (!recovery.ok || !recovery.locator) throw new Error('Expected the new recovery key');
        former.push({ mode: 'e2ee', credentials: person.credentials });
        await person.signInWith({ secret: encodeBase64(recovery.bytes, 'base64url'), recoveryLocator: encodeBase64(recovery.locator, 'base64url'),
            ...await authGetTokenAtEndpoint({ endpointUrl: homeUrl, serverId: homeId, serverIdentityId: homeId, secret: recovery.bytes,
                locator: recovery.locator, expectedAccountId: person.accountId, requireExistingAccount: true }) } as AuthCredentials);
    }
    return former;
}

it.each([1, 2])('hands everything over as soon as the service is back after %s new recovery keys that it never heard of', async keys => {
    await withPerson(async person => {
        const { service, weekly, daily } = person;
        const formerDevice = person.request();
        const former = await replaceKeysUnheard(person, keys);
        service.connection = 'open';

        // The former key signs nobody in, and a sign-in of today can't use it either.
        expect(await person.use(former[0], formerDevice)).toMatchObject({ error: 'invalid_token' });
        for (const key of former) expect(await person.use(key)).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        expect(await person.column()).toBeNull();
        expect(service.changes).toBeGreaterThanOrEqual(keys);
        expect(await person.use()).toMatchObject({ ok: true, result: ['sign-in works'] });

        for (const report of [weekly, daily]) expect(await person.report(report)).toMatchObject({ ok: false, errorCode: 'broker_permission_unconfirmed' });
        const account = await captureLazyActionAccountContext(person.serverId);
        try {
            expect(await allowPausedBrokerPermissions(account, [weekly.digest])).toEqual([weekly.digest]);
        } finally { account.dispose(); }
        expect(await person.report(weekly)).toMatchObject({ ok: true, result: 'weekly' });

        expect(await person.connectAgain()).toMatchObject({ ok: true });
        expect(await person.use()).toMatchObject({ ok: true, result: ['connected again'] });
        expect(await person.remove()).toMatchObject({ ok: true });
        expect(await person.use()).toMatchObject({ ok: false });
    });
});

it('sends no later change after the service refused the one before it', async () => {
    await withPerson(async person => {
        await replaceKeysUnheard(person, 2);
        const waiting = z.array(SignedBrokerSignerChangeV1Schema).parse(await person.column());
        expect(waiting).toHaveLength(2);
        await person.service.restore();
        const sent = person.forwardedChanges.length;
        person.service.connection = 'open';
        expect(await person.use()).toMatchObject({ ok: false });
        const answered = person.forwardedChanges.slice(sent);
        expect(answered.length).toBeGreaterThan(0);
        // Currentness and the press can both try the first change. Its refusal ends the chain.
        expect(answered.every(change => change.signature === waiting[0]?.signature && change.status === 403)).toBe(true);
        expect(await person.column()).toBeNull();
    });
});

/** A connected account that the service still holds under a key this device doesn't have. */
async function withAccountLeftBehind(run: (left: Readonly<{
    person: Awaited<ReturnType<typeof createPerson>>;
    account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    persistence: ReturnType<typeof createUiConnectedAccountCredentialPersistence>;
    ref: QualifiedConnectedAccountRef;
    row: Awaited<ReturnType<ReturnType<typeof createUiConnectedAccountCredentialPersistence>['writeBrokerCredential']>>;
}>) => Promise<void>) {
    await withPerson(async person => {
        await person.turnEncryption('off', []);
        person.forgetPlainSigner();
        await person.turnEncryption('on', []);
        const account = await captureLazyActionAccountContext(person.serverId);
        try {
            const persistence = createUiConnectedAccountCredentialPersistence(account);
            const { entryDigest, signedEntry } = person.connected;
            const { ref } = signedEntry.entry;
            if (!('service' in ref)) throw new Error('Expected the connected account');
            await run({ person, account, persistence, ref, row: await persistence.writeBrokerCredential({ ref,
                expectedCredentialRevision: null, expectedConfigurationRevision: null, kept: { v: 1, entryDigest, signedEntry } }) });
        } finally { account.dispose(); }
    });
}

it('connects an account again although the service still holds it under another key', async () => {
    await withAccountLeftBehind(async ({ person, account, persistence, ref, row }) => {
        expect(await person.use()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        expect(await createUiConnectedAccountBroker(account)?.saveTyped({ intent: 'reconnect', ...ref, authenticationModeId: 'token',
            expectedCredentialRevision: row.credentialRevision, expectedCredentialConfigurationRevision: row.configurationRevision,
            expectedConfigurationRevision: '', sourceCustody: { kind: 'development', registeredRootId: 'fixture' },
            stagedCredentials: { label: 'connected again' }, displayName: 'Fixture', scopes: [] })).toEqual({ status: 'connected', account: ref });
        const saved = await persistence.readBrokerCredential(ref);
        if (!saved) throw new Error('Expected the account');
        expect(await person.use(undefined, undefined, saved.entryDigest)).toMatchObject({ ok: true, result: ['connected again'] });
    });
});

it('says that the access may still exist at the provider when the service kept what the person removed', async () => {
    await withAccountLeftBehind(async ({ person, account, persistence, ref, row }) => {
        const notices = () => readPresentationNotices().map(({ message }) => message);
        const remain = t('standingPermissions.accessMayRemain');
        expect(notices()).not.toContain(remain);
        const actionId = CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1;
        expect(await createUiConnectedServiceAction(account)({ actionId,
            input: { account: ref, expectedCredentialRevision: row.credentialRevision, cleanupGroupReferences: false },
            context: { surface: 'ui', authority: 'present_user', presentUserConfirmation: { actionId } } })).toMatchObject({ status: 'revoked' });
        expect(await persistence.readBrokerCredentialSnapshot(ref)).toBeNull();
        expect(notices()).toContain(remain);
    });
});

it('says a refusal of the service is a failure, not that it is out of reach', async () => {
    await withPerson(async person => {
        person.service.refusal = 'broker_scope_mismatch';
        await expect(person.turnEncryption('off', [])).rejects.toMatchObject({ code: 'broker_scope_mismatch',
            message: t('settingsAccount.encryptionUpdateFailed') });
        person.service.refusal = 'broker_operation_unavailable';
        await expect(person.turnEncryption('off', [])).rejects.toMatchObject({ message: t('standingPermissions.switchUnreachable') });
        person.service.refusal = null;
        expect(await person.report(person.weekly)).toMatchObject({ ok: true });
    });
});
