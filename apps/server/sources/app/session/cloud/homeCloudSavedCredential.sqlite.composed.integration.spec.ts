import { randomBytes, randomUUID } from 'node:crypto';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { SessionSpawnNewHomeActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerPrivateLabelRecipientCensusRoute } from '@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { startHomeCloudPublisherHost } from '@/app/session/cloud/startHomeCloudPublisherHost';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import * as logging from '@/utils/logging/log';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

const providers = [
    { agent: 'cursor', service: 'cursor-account', environment: 'fixture', origin: 'https://api.cursor.com', post: '/v1/agents' },
    { agent: 'devin', service: 'devin-cloud-account', environment: 'org-fixture/owner/repo', origin: 'https://api.devin.ai', post: '/v3/organizations/org-fixture/sessions' },
    { agent: 'droid', service: 'factory-cloud', environment: 'environment:env-one', origin: 'https://api.factory.ai', post: '/api/v0/droid/execute' },
] as const;

it.each(providers)('starts $agent on the Home from an encrypted App account with a separate saved key', async provider => {
    const homeOrigin = 'https://cloud-home.example.test';
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'home-cloud-saved-key-', env: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
        HAPPIER_CANONICAL_SERVER_URL: homeOrigin,
    } });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const key = `synthetic-${provider.agent}-vendor-key`;
    const authorization = provider.agent === 'cursor' ? `Basic ${Buffer.from(`${key}:`).toString('base64')}` : `Bearer ${key}`;
    const requests: { method: string; path: string; authenticated: boolean }[] = [];
    const reply = 'Reply from the test vendor';
    const vendorId = 'bc-00000000-0000-0000-0000-000000000001';
    const fetchVendor = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const method = input instanceof Request ? input.method : init?.method ?? 'GET';
        const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin !== provider.origin) throw new Error('Unexpected request outside the fixture vendor');
        requests.push({ method, path: url.pathname, authenticated: headers.get('authorization') === authorization });
        if (method === 'POST' && url.pathname === provider.post) {
            if (provider.agent === 'cursor') return Response.json({
                agent: { id: vendorId }, run: { id: 'run-1', agentId: vendorId, status: 'CREATING' },
            });
            if (provider.agent === 'droid') return Response.json({ sessionId: vendorId, computerId: 'fixture-computer', messageId: 'prompt-1' }, { status: 202 });
            return Response.json({ session_id: vendorId, org_id: 'org-fixture', url: `https://app.devin.ai/sessions/${vendorId}`,
                status: 'running', tags: [], created_at: 1700000000, updated_at: 1700000010 });
        }
        if (provider.agent === 'cursor' && url.pathname === '/v1/environments/fixture') {
            return Response.json({ id: 'fixture', name: 'Selected environment' });
        }
        if (provider.agent === 'cursor' && url.pathname === `/v1/agents/${vendorId}/runs/run-1/stream`) {
            const frame = JSON.stringify({ runId: 'run-1', status: 'FINISHED', text: `${reply} ${key}` });
            return new Response(`event: result\ndata: ${frame}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
        }
        return new Response(null, { status: 404 });
    });
    const debug = vi.spyOn(logging, 'debug');
    const warn = vi.spyOn(logging, 'warn');
    const log = vi.spyOn(logging, 'log');
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const publisher = startHomeCloudPublisherHost(app, createSessionPublisherPresence());
    let device: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Expected to start on the Home'); } });
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        registerSavedSecretResourceRoutes(app);
        registerAccountEncryptionRoutes(app);
        registerPrivateLabelRecipientCensusRoute(app);
        sessionPendingRoutes(app);
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected a Home identity');
        const secret = randomBytes(32);
        const contentKey = resolveAccountContentSecretKey({ type: 'legacy', secret });
        const { id: accountId } = await db.account.create({ data: {
            encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(nacl.box.keyPair.fromSecretKey(contentKey).publicKey, nacl.sign.keyPair.fromSeed(secret)),
        } });
        await enrollE2eeFixtureAccount(accountId, secret);
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = { token, secret: encodeBase64(secret, 'base64url') };
        const headers = { authorization: `Bearer ${token}` };
        await homes.addHome({ name: 'Cloud Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: 'e2ee' });
        const refusals: string[] = [];
        device = await restoreServerAccountForTest({
            serverUrl: homeOrigin, serverIdentityId: homeId, accountId, credentials, configureSocket: configureConnectedServerSocketBoundary,
            async request(input, init) {
                const url = new URL(String(input));
                if (!url.pathname.startsWith('/v1/actions/') && !url.pathname.startsWith('/v4/connect/qualified/') && !url.pathname.startsWith('/v1/account/saved-secrets/')
                    && url.pathname !== '/v1/account/encryption/currentness'
                    && url.pathname !== PRIVATE_LABEL_RECIPIENT_CENSUS_PATH) {
                    return homes.request(input, init);
                }
                const response = await app.inject({
                    method: (init?.method ?? 'GET') as 'GET' | 'POST' | 'PATCH',
                    url: url.pathname + url.search,
                    headers: Object.fromEntries(new Headers(init?.headers)),
                    ...(init?.body ? { payload: String(init.body) } : {}),
                });
                if (response.statusCode >= 400) {
                    const code = response.json().error;
                    expect(response.body.includes(key) || response.body.includes(authorization)).toBe(false);
                    refusals.push(`${url.pathname} ${response.statusCode} ${typeof code === 'string' && /^[a-z_]+$/.test(code) ? code : ''}`);
                }
                return new Response(response.statusCode === 304 ? null : response.body, { status: response.statusCode,
                    headers: Object.fromEntries(Object.entries(response.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) });
            },
        });
        const [{ captureLazyActionAccountContext }, { createUiConnectedServiceAction }, { createUiConnectedAccountCredentialPersistence },
            { prepareHomeCloudConsentCredentialCopy }, { createSavedSecretResource, allocateSavedSecretResourceIdInContext },
            { executeAccountHomeCloudAction }, { createHomeDomainActionExecutorForScope, homeDomainFailureFromActionFailure }] = await Promise.all([
            import('../../../../../ui/sources/sync/ops/actions/actionAccountContext'),
            import('../../../../../ui/sources/sync/ops/actions/connectedServiceActionDeps'),
            import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountCredentialPersistence'),
            import('../../../../../ui/sources/sync/ops/connectedAccounts/prepareHomeCloudConsentCredentialCopy'),
            import('../../../../../ui/sources/sync/ops/settings/savedSecretResourceOperations'),
            import('../../../../../ui/sources/sync/api/externalActionAccountTransport'),
            import('../../../../../ui/sources/sync/api/home/homeDomainActions'),
        ]);
        const account = await captureLazyActionAccountContext(device.serverId);
        expect(account.accountId).toBe(accountId);
        const scope = { serverId: account.serverId, accountId };
        const ref = { service: { pluginId: `happier.agent.${provider.agent}`, localId: provider.service }, accountId: randomUUID() };
        try {
            const persistence = createUiConnectedAccountCredentialPersistence(account);
            if (provider.agent === 'cursor') {
                const saved = await createUiConnectedServiceAction(account)({
                    actionId: CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1,
                    input: { account: ref, modeId: 'api-key', fields: { token: key } },
                    context: { surface: 'ui', authority: 'present_user' },
                });
                expect(saved, refusals.join(', ')).toMatchObject({ account: ref });
            } else {
                const settled = await persistence.settlement.settle({
                    intent: 'connect', service: ref.service, accountId: ref.accountId, authenticationModeId: 'token', credentialKind: 'token',
                    expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
                    sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture-1', installSource: 'archive' },
                    stagedCredentials: { token: key, ...(provider.agent === 'devin' ? { organizationId: 'org-fixture' } : {}) },
                    credentialSecretResources: { token: { resourceId: await allocateSavedSecretResourceIdInContext(account), displayName: 'Cloud key' } },
                    displayName: 'Cloud account', scopes: [],
                });
                expect(settled, JSON.stringify({ status: settled.status, code: 'code' in settled ? settled.code : undefined, cause: 'diagnostic' in settled ? settled.diagnostic?.details : undefined, refusals })).toMatchObject({ status: 'connected', account: ref });
            }
            const snapshot = await persistence.readCredential(ref);
            if (!snapshot) throw new Error('Expected the App to persist the credential');
            const plaintext = await persistence.content.open('credential', 'e2ee', snapshot.content);
            const field = provider.agent === 'cursor' ? 'apiKey' : 'token';
            expect(JSON.stringify(plaintext).includes(key)).toBe(false);
            expect(plaintext).toMatchObject({ secretRefs: { [field]: expect.any(String) } });

            const input = SessionSpawnNewHomeActionInputV2Schema.parse({
                agentTarget: { kind: 'agent', identity: { pluginId: ref.service.pluginId, localId: provider.agent } },
                directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' },
                configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                    permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: {},
                    providerEnvironment: { selection: { savedEnvironmentId: provider.environment } } },
                connectedServices: { v: 2, bindingsByServiceId: {
                    [buildQualifiedPluginContributionKey(ref.service)]: { source: 'connected', selection: 'profile', profileId: ref.accountId },
                } },
                initialInput: { text: 'Start on this Home' },
            });
            const start = () => executeAccountHomeCloudAction({
                account, actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: `new-session-attempt-${randomUUID()}`, input,
                context: { surface: 'ui', authority: 'present_user' },
            });
            const withoutAllow = await start();
            expect(JSON.stringify(withoutAllow).includes(key)).toBe(false);
            expect(withoutAllow).toMatchObject({ ok: false, errorCode: 'cloud_credential_missing', effectAttempted: false });
            expect(requests).toEqual([]);

            const copy = await prepareHomeCloudConsentCredentialCopy({ scope, ref });
            if (!copy.ok) throw new Error(copy.code);
            expect(copy.credentialCopy.values[field] === key).toBe(true);
            expect(copy.credentialCopy.credentialRevision).toBe(snapshot.credentialRevision);

            const executeHomeAction = createHomeDomainActionExecutorForScope(scope, undefined, undefined, account);
            const allowed = await createSavedSecretResource({
                scope, name: 'Allow Cloud Session', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
                createdForCloudSession: true, cloudSessionCredential: copy.credentialCopy,
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                executeAdmittedMutation: async ({ actionId, input, parse }) => {
                    const result = await executeHomeAction({ actionId, input, context: { surface: 'ui', authority: 'present_user' } });
                    const failure = ActionExecuteFailureSchema.safeParse(result);
                    return failure.success
                        ? { kind: 'failed', failure: homeDomainFailureFromActionFailure(failure.data, actionId) }
                        : { kind: 'succeeded', value: parse(result) };
                },
            });
            expect(allowed.ok, JSON.stringify({ code: allowed.ok ? undefined : allowed.failure?.code, refusals })).toBe(true);
            const started = await start();
            expect(JSON.stringify(started).includes(key)).toBe(false);
            expect(started, refusals.join(', ')).toMatchObject({ ok: true, result: { sessionId: expect.any(String) } });
            if (!started.ok) throw new Error(started.errorCode);
            const { sessionId } = started.result as { sessionId: string };
            await vi.waitFor(async () => {
                const response = await app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/pending`, headers });
                expect(response.statusCode).toBe(200);
                expect(response.body.includes(key) || response.body.includes(authorization)).toBe(false);
                expect(requests.filter(({ method }) => method === 'POST'),
                    JSON.stringify(response.json().pending?.map((row: { deliveryStatus?: unknown }) => row.deliveryStatus)))
                    .toEqual([{ method: 'POST', path: provider.post, authenticated: true }]);
                const messages = await db.sessionMessage.findMany({ where: { sessionId }, select: { content: true } });
                const transcript = JSON.stringify(messages);
                expect(transcript.includes(key) || transcript.includes(authorization)).toBe(false);
                expect(transcript.includes(provider.agent === 'cursor' ? reply : 'Start on this Home'),
                    JSON.stringify({ paths: requests.map(({ path }) => path), messageCount: messages.length })).toBe(true);
            }, { timeout: 10_000 });
            expect(requests.every(({ authenticated }) => authenticated)).toBe(true);
            const logs = JSON.stringify([debug.mock.calls, warn.mock.calls, log.mock.calls], (_name, value) =>
                value instanceof Error ? { name: value.name, message: value.message } : value);
            expect(logs.includes(key) || logs.includes(authorization)).toBe(false);
        } finally {
            account.dispose();
        }
    } finally {
        try {
            await device?.dispose();
            await publisher.close();
            await app.close();
            await homes.reset();
        } finally {
            fetchVendor.mockRestore();
            debug.mockRestore();
            warn.mockRestore();
            log.mockRestore();
            await home.close();
        }
    }
}, 90_000);
