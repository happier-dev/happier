import { createHash, randomBytes } from 'node:crypto';

import { ACCOUNT_ERASURE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountErasure';
import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import { HOME_IDENTITY_ACTION_PATHS_V1, TEAM_IDENTITY_ACTION_PATHS_V1 } from '@happier-dev/protocol/actions';
import { BROKER_ENTRIES_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { WORKOS_BROKER_KEY_MODE } from '@happier-dev/protocol/teams';
import { expect, it, vi } from 'vitest';

import { registerAccountErasureRoute } from '@/app/api/routes/auth/registerAccountErasureRoute';
import { registerAuthEntryRoute } from '@/app/api/routes/auth/registerAuthEntryRoute';
import { registerKeyChallengeAuthRoute } from '@/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { connectOAuthExternalRoutes } from '@/app/api/routes/connect/connectRoutes.oauthExternal';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { registerHomeIdentityRoutes } from '@/app/api/routes/home/homeIdentityRoutes';
import { registerHomeSettingsRoutes } from '@/app/api/routes/home/homeSettingsRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createDisabledAuthEmailDelivery } from '@/app/auth/email/authEmailAdapters';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { readHomeConfigEnv, setHomeSettings as saveHomeSettings } from '@/app/home/settings/homeSettings';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { registerTeamIdentityRoutes } from '@/app/teams/identity/registerTeamIdentityRoutes';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';

// Only the installed App may sign for an Account without encryption.
vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});
vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

async function withSettingsConfirmation<T>(write: () => Promise<T>): Promise<T> {
    const { Modal } = await import('../../../../../ui/sources/modal');
    const unmount = Modal.registerProvider({
        showModal: modal => {
            if (modal.type !== 'custom') throw new Error('Expected the settings confirmation');
            const answer: unknown = modal.props?.onAnswer;
            if (typeof answer !== 'function') throw new Error('The App did not accept a confirmation');
            queueMicrotask(() => answer(true));
            return 'workos-app-settings-review';
        },
        hideModal() {},
        hideAllModals() {},
        updateCustomModalProps() {},
    });
    try {
        return await write();
    } finally {
        unmount();
    }
}

it.each(['remove connection', 'close connecting Account', 'omitted WorkOS projection', 'rotate and remove platform key', 'remove a Home-stored key without a Broker binding'] as const)(
    'administers WorkOS from the App and signs in to Home across a restart (%s)', async (ending) => {
    const homeOrigin = 'https://workos-home.test';
    const appOrigin = 'https://workos-app.test';
    const brokerOrigin = 'https://workos-broker.internal.test';
    const portalUrl = 'https://setup.workos.example/setup/private-capability';
    const apiKey = 'sk_test_workos_app_fixture';
    const newKey = 'sk_test_workos_replaced_fixture';
    const nextKey = 'sk_test_workos_next_fixture';
    const refusedKey = 'sk_test_workos_bad_fixture';
    const clientId = 'client_workos_app';
    const displayName = 'Company sign-in';
    const submitToken = randomBytes(32).toString('base64url');
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-workos-app-', env: {
        HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
        HAPPIER_WEBAPP_URL: appOrigin,
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
    } });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const createHomeApi = () => {
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHomeSettingsRoutes(app, { authEmailDelivery: createDisabledAuthEmailDelivery() });
        registerHomeIdentityRoutes(app);
        registerTeamIdentityRoutes(app);
        registerHomeBrokerRoutes(app);
        registerAccountErasureRoute(app);
        registerAuthEntryRoute(app, { isEmailDeliveryReady: () => false });
        registerKeyChallengeAuthRoute(app);
        featuresRoutes(app);
        connectOAuthExternalRoutes(app);
        return app;
    };
    let homeApi = createHomeApi();
    const storage = await createBrokerTestDatabase();
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        await db.homeGovernancePolicy.create({ data: { id: 'home', authenticationPolicy: { v: 1, admission: 'self_service' } } });
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = { token };
        if (ending === 'remove a Home-stored key without a Broker binding') {
            delete process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN;
            try {
                const seeded = await saveHomeSettings({ actorAccountId: accountId, write: {
                    expectedRevision: 0, values: { WORKOS_CLIENT_ID: clientId },
                    secrets: { WORKOS_API_KEY: { replace: apiKey } },
                } });
                expect(seeded.status).toBe('applied');
                const { encryptedSecrets } = await db.homeSettings.findUniqueOrThrow({ where: { id: 'home' } });
                expect(encryptedSecrets).not.toBeNull();
            } finally {
                process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = brokerOrigin;
            }
        }
        await homes.addHome({ name: 'WorkOS Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: 'plain' });

        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const keyId = 'workos-app-test-key';
        const pin = {
            v: 1 as const, homeOrigin, homeId, brokerId: 'workos-app-broker', proofLifetimeMs: 55_000,
            wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
            callbackUrl: `${brokerOrigin}/v1/broker/oauth/callback`,
            appCallbackUrl: `${appOrigin}/oauth/connected-account/callback`,
        };
        const config = await import('../../../../../ui/sources/sync/runtime/appConfig');
        vi.spyOn(config, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });

        const externalId = 'happier:' + homeId + ':home';
        const organizationId = 'org_workos_app';
        const workosConnectionId = 'conn_company';
        const alternateWorkosConnectionId = 'conn_alternate';
        const teamOrganizations = new Map<string, { organizationId: string; connectionId: string }>();
        let signingInTo = { organizationId, connectionId: workosConnectionId };
        const providerCalls: string[] = [];
        const observedKeys: string[] = [];
        let expectedKey = apiKey;
        let lostReplacementAnswer = false;
        let existingUnlinkedOrganization = true;
        let workosConnectionPresent = true;
        let browserCodeChallenge: string | null = null;
        const providerProfileId = 'prof_workos_app';
        const providerAccessToken = 'access_token_workos_app';
        let providerCode = '';
        broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId: pin.brokerId, proofLifetimeMs: pin.proofLifetimeMs,
            key: { keyId, publicKey, privateKey }, submissionTokens: [{ homeId, token: submitToken }],
            oauthCallbackUrl: pin.callbackUrl, oauthAppCallbackUrl: pin.appCallbackUrl,
            resolveProviderAddresses: async () => ['1.1.1.1'],
            async fetchProvider(target, init) {
                const url = new URL(String(target));
                const path = decodeURIComponent(url.pathname);
                const method = init?.method ?? 'GET';
                providerCalls.push(method + ' ' + path);
                const authorization = new Headers(init?.headers).get('authorization');
                if (path === '/organizations' && method === 'GET') {
                    const presented = authorization?.replace(/^Bearer /u, '') ?? '';
                    observedKeys.push(presented);
                    if (presented === refusedKey) return Response.json({ message: 'Invalid API key' }, { status: 401 });
                    expect([apiKey, newKey, nextKey]).toContain(presented);
                    return Response.json({ object: 'list', data: [], list_metadata: { before: null, after: null } });
                }
                if (path === '/sso/token' && method === 'POST') {
                    const form = new URLSearchParams(await new Response(init?.body).text());
                    observedKeys.push(form.get('client_secret') ?? '');
                    expect(Object.fromEntries(form)).toMatchObject({
                        client_id: clientId, client_secret: expectedKey, grant_type: 'authorization_code', code: providerCode,
                        code_verifier: expect.any(String),
                    });
                    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(browserCodeChallenge);
                    return Response.json({ access_token: providerAccessToken, profile: {
                        id: providerProfileId, idp_id: 'idp_person',
                        email: signingInTo.connectionId === workosConnectionId
                            ? 'company-user@example.test' : signingInTo.connectionId + '@example.test',
                        organization_id: signingInTo.organizationId, connection_id: signingInTo.connectionId, connection_type: 'GenericSAML',
                        first_name: 'Company', last_name: 'User',
                    } });
                }
                observedKeys.push(authorization?.replace(/^Bearer /u, '') ?? '');
                expect(authorization).toBe('Bearer ' + expectedKey);
                if (path === '/organizations/external_id/' + externalId) {
                    return existingUnlinkedOrganization
                        ? Response.json({ external_id: externalId, id: 'org_existing', name: 'Existing organization', domains: [] })
                        : Response.json({ message: 'not found' }, { status: 404 });
                }
                if (path.startsWith('/organizations/external_id/')) {
                    expect(teamOrganizations.has(path.slice('/organizations/external_id/'.length))).toBe(true);
                    return Response.json({ message: 'not found' }, { status: 404 });
                }
                if (path === '/connections' && method === 'GET') {
                    const team = [...teamOrganizations.values()].find(team => team.organizationId === url.searchParams.get('organization_id'));
                    if (team) {
                        return Response.json({ object: 'list', data: [
                            { object: 'connection', id: team.connectionId, organization_id: team.organizationId,
                                name: 'Team SSO', connection_type: 'GenericSAML', state: 'active' },
                        ], list_metadata: { before: null, after: null } });
                    }
                    expect(url.searchParams.get('organization_id')).toBe(organizationId);
                    return Response.json({ object: 'list', data: [
                        ...(workosConnectionPresent ? [{ object: 'connection', id: workosConnectionId, organization_id: organizationId,
                            name: 'Company SSO', connection_type: 'GenericSAML', state: 'active' }] : []),
                        { object: 'connection', id: alternateWorkosConnectionId, organization_id: organizationId,
                            name: 'Alternate SSO', connection_type: 'GenericSAML', state: 'active' },
                        { object: 'connection', id: 'conn_foreign', organization_id: 'org_foreign',
                            name: 'Foreign SSO', connection_type: 'GenericSAML', state: 'active' },
                    ], list_metadata: { before: null, after: null } });
                }
                if (path === '/connections/' + workosConnectionId && method === 'DELETE') {
                    expect(workosConnectionPresent).toBe(true);
                    workosConnectionPresent = false;
                    return new Response(null, { status: 204 });
                }
                const body = await new Response(init?.body).json();
                if (path === '/organizations' && method === 'POST') {
                    const team = teamOrganizations.get(body.external_id);
                    if (team) return Response.json({ ...body, id: team.organizationId, domains: [] }, { status: 201 });
                    expect(body).toMatchObject({ external_id: externalId, name: displayName });
                    return Response.json({ ...body, id: organizationId, domains: [] }, { status: 201 });
                }
                if (path === '/portal/generate_link') {
                    expect([organizationId, ...[...teamOrganizations.values()].map(team => team.organizationId)]).toContain(body.organization);
                    expect(body.intent).toBe('sso');
                    expect(new URL(body.return_url).origin).toBe(appOrigin);
                    return Response.json({ link: portalUrl });
                }
                throw new Error('Unexpected WorkOS request ' + method + ' ' + path);
            },
        });
        const privateApp = broker.app;
        const originalFetch = globalThis.fetch;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== brokerOrigin) return originalFetch(input, init);
            const answer = await privateApp.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            if (lostReplacementAnswer && url.pathname === BROKER_ENTRIES_PATH_V1
                && answer.statusCode === 201 && JSON.parse(String(init?.body)).entry?.replaces) {
                lostReplacementAnswer = false;
                throw new Error('Connection closed after the replacement committed');
            }
            return new Response(answer.body, { status: answer.statusCode, headers: { 'cache-control': String(answer.headers['cache-control'] ?? '') } });
        });

        const portalPath = HOME_IDENTITY_ACTION_PATHS_V1['home.identity.workos.adminPortalLink.create'];
        const brokerPaths = new Set<string>([HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1]);
        const homePaths = new Set<string>([
            ...brokerPaths, ...Object.values(HOME_IDENTITY_ACTION_PATHS_V1), ...Object.values(TEAM_IDENTITY_ACTION_PATHS_V1),
            homeDomainActionPathForMethod('home.settings.get', 'POST'),
            homeDomainActionPathForMethod('home.settings.set', 'POST'),
        ]);
        const homeMessages: { path: string; input: string | undefined; status: number; output: string; cacheControl: unknown }[] = [];
        connection = await restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId, credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                    const answer = await homeApi.inject({ method: 'GET', url: url.pathname,
                        headers: Object.fromEntries(new Headers(init?.headers)) });
                    return new Response(answer.body, { status: answer.statusCode, headers: { 'content-type': 'application/json' } });
                }
                if (!homePaths.has(url.pathname)) return homes.request(input, init);
                const payload = init?.body == null ? undefined : String(init.body);
                const answer = await homeApi.inject({ method: 'POST', url: url.pathname + url.search,
                    headers: Object.fromEntries(new Headers(init?.headers)), payload });
                let output = answer.body;
                if (ending === 'omitted WorkOS projection'
                    && url.pathname === homeDomainActionPathForMethod('home.settings.get', 'POST')) {
                    const projection = answer.json();
                    delete projection.workosBroker;
                    output = JSON.stringify(projection);
                }
                homeMessages.push({ path: url.pathname, input: payload, status: answer.statusCode,
                    output, cacheControl: answer.headers['cache-control'] });
                return new Response(output, { status: answer.statusCode, headers: { 'content-type': 'application/json' } });
            },
        });
        const scope = { serverId: connection.serverId, accountId };

        const { getHomeSettings, setHomeSettings } = await import('../../../../../ui/sources/sync/ops/home/homeGovernanceOperations');
        const prior = await getHomeSettings({ scope });
        if (ending !== 'omitted WorkOS projection') {
            expect(prior).toMatchObject({ kind: 'succeeded', value: { workosBroker: { binding: null } } });
        }
        if (prior.kind !== 'succeeded') throw new Error('The App could not read Home settings');
        if (ending === 'omitted WorkOS projection') expect(prior.value).not.toHaveProperty('workosBroker');
        if (ending === 'remove a Home-stored key without a Broker binding') {
            const cleared = await withSettingsConfirmation(() => setHomeSettings({ scope, currentSettings: prior.value, expectedRevision: prior.value.revision,
                values: { WORKOS_CLIENT_ID: null }, secrets: { WORKOS_API_KEY: { clear: true } },
            }));
            expect(homeMessages.some(message => message.path === homeDomainActionPathForMethod('home.settings.set', 'POST'))).toBe(true);
            expect(cleared).toMatchObject({ kind: 'succeeded', value: { revision: prior.value.revision + 1 } });
            const { encryptedSecrets } = await db.homeSettings.findUniqueOrThrow({ where: { id: 'home' } });
            expect(encryptedSecrets).toBeNull();
            expect(homeMessages.some(message => message.path === HOME_BROKER_WITHDRAW_ENTRY_PATH_V1)).toBe(false);
            return;
        }
        const saveKey = () => setHomeSettings({ scope, expectedRevision: prior.value.revision, currentSettings: prior.value,
            values: { WORKOS_CLIENT_ID: clientId }, secrets: { WORKOS_API_KEY: { replace: apiKey } },
        });
        if (ending === 'omitted WorkOS projection') {
            const saved = await withSettingsConfirmation(saveKey);
            expect(JSON.stringify(homeMessages.map(({ input }) => input)).includes(apiKey)).toBe(false);
            expect(saved.kind).toBe('succeeded');
            expect(homeMessages.some(message => message.path === HOME_BROKER_ENTRIES_PATH_V1 && message.status === 201)).toBe(true);
            return;
        }
        const saved = await saveKey();
        expect(saved, JSON.stringify(homeMessages.map(({ path, status }) => ({ path, status })))).toMatchObject({
            kind: 'succeeded', value: {
                workosBroker: { binding: { homeId, brokerId: pin.brokerId, clientId, entryDigest: expect.any(String),
                    permissionId: expect.any(String), permissionDigest: expect.any(String) } },
                entries: expect.arrayContaining([
                    expect.objectContaining({ key: 'WORKOS_CLIENT_ID', value: clientId }),
                    expect.objectContaining({ key: 'WORKOS_API_KEY', secretSet: true }),
                ]),
            },
        });
        expect(homeMessages.filter(message => brokerPaths.has(message.path))
            .map(({ path, status }) => [path, status])).toEqual([
            [HOME_BROKER_ENTRIES_PATH_V1, 201], [HOME_BROKER_PERMISSIONS_PATH_V1, 201], [HOME_BROKER_JOBS_PATH_V1, 200],
        ]);

        const { createIdentityAdministrationClient } = await import('../../../../../ui/sources/components/settings/teams/identity/identityAdministrationClient');
        const identity = createIdentityAdministrationClient(scope);
        const draft = await identity.execute('teams.identity.workos.connection.create', { v: 1, teamId: null, displayName });
        expect(draft).toMatchObject({ ok: true, value: { connection: {
            teamId: null, workosBroker: { organization: null, platform: { clientId } },
        } } });
        if (!draft.ok) throw new Error('The App could not create the WorkOS draft');
        const { connection: company } = draft.value;
        const portalInput = { v: 1, teamId: null, connectionId: company.id, intent: 'sso' } as const;
        const projection = { binding: company.workosBroker, displayName: company.provider.displayName };
        const refused = await identity.executeWorkosAdminPortal(portalInput, projection);
        expect(refused).toMatchObject({ ok: false, failure: { code: 'workos_organization_link_required' } });
        expect(providerCalls).toEqual(['GET /organizations/external_id/' + externalId]);
        await expect(db.teamIdentityConnection.findUnique({ where: { id: company.id } }))
            .resolves.toMatchObject({ externalReference: { organizationId: null } });

        existingUnlinkedOrganization = false;
        const result = await identity.executeWorkosAdminPortal(portalInput, projection);
        expect(result).toEqual({ ok: true, value: { url: portalUrl } });
        const portal = homeMessages.find(message => message.path === portalPath && message.status === 200);
        expect(portal).toMatchObject({ status: 200, cacheControl: 'no-store' });
        if (!portal?.input) throw new Error('Expected the signed App portal request');
        const sealed = JSON.parse(portal.output);
        expect(sealed).toEqual({ sealedAnswer: expect.any(String) });

        const replay = await homeApi.inject({ method: 'POST', url: portalPath, payload: portal.input,
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
        expect(replay.statusCode).toBe(200);
        expect(replay.headers['cache-control']).toBe('no-store');
        expect(replay.json()).toEqual(sealed);
        expect(providerCalls).toEqual([
            'GET /organizations/external_id/' + externalId, 'GET /organizations/external_id/' + externalId,
            'POST /organizations', 'POST /portal/generate_link',
        ]);

        const storedSettings = await db.homeSettings.findUnique({ where: { id: 'home' } });
        expect(storedSettings?.values).toMatchObject({ workosBroker: { homeId, clientId, brokerId: pin.brokerId } });
        expect((await readHomeConfigEnv()).WORKOS_API_KEY).toBeUndefined();
        const storedConnection = await db.teamIdentityConnection.findUnique({ where: { id: company.id } });
        expect(storedConnection).toMatchObject({ externalReference: { organizationId } });
        const listed = await identity.execute('teams.identity.connections.list', { v: 1, teamId: null });
        if (!listed.ok) throw new Error('The App could not list the Home identity connections: ' + listed.failure.code);
        const linked = listed.value.items.find(item => item.id === company.id);
        if (!linked?.workosBroker) throw new Error('The App could not read the linked WorkOS connection');
        const connectionRef = { v: 1, teamId: null, connectionId: company.id } as const;
        const providerCallsBeforeLifecycle = providerCalls.length;
        const candidateList = await identity.execute('teams.identity.workos.reconcile', {
            ...connectionRef, expectedRevision: linked.revision,
        });
        expect(candidateList).toMatchObject({ ok: true, value: { outcome: 'selection_required', candidates: [
            { connectionId: workosConnectionId }, { connectionId: alternateWorkosConnectionId },
        ] } });
        if (!candidateList.ok) throw new Error('The App could not reconcile the upstream connection');
        const selected = await identity.execute('teams.identity.workos.connection.set', {
            ...connectionRef, expectedRevision: candidateList.value.connection.revision, workosConnectionId,
        }, { workosBinding: candidateList.value.connection.workosBroker });
        expect(selected).toMatchObject({ ok: true, value: { connection: { enabled: false,
            externalReference: { organizationId, connectionId: workosConnectionId },
        } } });
        if (!selected.ok) throw new Error('The App could not select the WorkOS connection');
        const providerId = selected.value.connection.provider.id;
        const homeCallback = `${homeOrigin}/v1/oauth/${providerId}/callback`;
        async function returnFromWorkos(launchUrl: string, callbackUrl = homeCallback) {
            const startUrl = new URL(launchUrl);
            expect(startUrl.origin + startUrl.pathname).toBe(callbackUrl);
            expect(startUrl.searchParams.get('browserStart')).toBeTruthy();
            const begin = await homeApi.inject({ method: 'GET', url: startUrl.pathname + startUrl.search });
            expect(begin.statusCode, begin.body).toBe(303);
            const providerStart = new URL(String(begin.headers.location));
            expect(providerStart.origin + providerStart.pathname).toBe('https://api.workos.com/sso/authorize');
            expect(providerStart.searchParams.get('connection')).toBe(signingInTo.connectionId);
            expect(providerStart.searchParams.get('client_id')).toBe(clientId);
            expect(providerStart.searchParams.get('code_challenge_method')).toBe('S256');
            browserCodeChallenge = providerStart.searchParams.get('code_challenge');
            expect(browserCodeChallenge).toBeTruthy();
            const cookieHeader = begin.headers['set-cookie'];
            const setCookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
            if (!setCookie) throw new Error('The Home did not bind the browser attempt');
            expect(setCookie).toMatch(/; Secure(?:;|$)/i);
            expect(setCookie).toMatch(/; HttpOnly(?:;|$)/i);
            expect(setCookie).toMatch(/; SameSite=Lax(?:;|$)/i);
            const browserCookie = setCookie.split(';')[0];
            expect(browserCookie).toMatch(/^__Host-happier-broker-oauth=/);

            // WorkOS returns the issued browser state to its registered Broker callback.
            const providerCallback = new URL(providerStart.searchParams.get('redirect_uri') ?? '');
            expect(providerCallback.origin).toBe(brokerOrigin);
            providerCode = 'workos-code-' + randomBytes(12).toString('hex');
            providerCallback.searchParams.set('code', providerCode);
            providerCallback.searchParams.set('state', providerStart.searchParams.get('state') ?? '');
            const brokerReturn = await privateApp.inject({ method: 'GET', url: providerCallback.pathname + providerCallback.search });
            expect(brokerReturn.statusCode, brokerReturn.body).toBe(303);
            const browserReturn = new URL(String(brokerReturn.headers.location));
            expect(browserReturn.origin + browserReturn.pathname).toBe(callbackUrl);
            expect([...browserReturn.searchParams.keys()]).toEqual(['attemptDigest']);
            const returnedAttempt = browserReturn.searchParams.get('attemptDigest');
            if (!returnedAttempt) throw new Error('The Broker did not return a continuation digest');
            return { callbackPath: browserReturn.pathname + browserReturn.search, browserCookie, returnedAttempt, setCookie, providerStart };
        }

        const startedTest = await identity.execute('teams.identity.connections.test.start', {
            ...connectionRef, expectedRevision: selected.value.connection.revision,
        });
        expect(startedTest).toMatchObject({ ok: true, value: { authorizeUrl: expect.any(String) } });
        if (!startedTest.ok) throw new Error('The App could not start the WorkOS connection test');
        const testBrowser = await returnFromWorkos(startedTest.value.authorizeUrl);
        const testCallback = await homeApi.inject({ method: 'GET', url: testBrowser.callbackPath,
            headers: { cookie: testBrowser.browserCookie } });
        expect(testCallback.statusCode, testCallback.body).toBe(302);
        const testReturn = new URL(String(testCallback.headers.location));
        const { resolveNativeAppLinkHref } = await import('../../../../../ui/sources/utils/url/nativeAppLink');
        expect.soft(testReturn.protocol).toBe('happier:');
        expect(resolveNativeAppLinkHref(testReturn.href)?.split('?')[0])
            .toBe(`/settings/home/${homeId}/sign-in-providers/connections/${company.id}`);
        const { runTeamIdentityProviderTestReturn } = await import('../../../../../ui/sources/components/settings/home/identity/identityProviderTestReturn');
        const tested = await runTeamIdentityProviderTestReturn({
            purpose: testReturn.searchParams.get('purpose'), resultHandle: testReturn.searchParams.get('resultHandle'),
            error: testReturn.searchParams.get('error'), teamId: connectionRef.teamId, connectionId: connectionRef.connectionId,
            consume: value => identity.execute('teams.identity.connections.test.consume', { v: 1, ...value }),
        });
        expect(tested).toMatchObject({ kind: 'consumed' });
        await expect(db.accountIdentity.count({ where: { provider: providerId } })).resolves.toBe(0);
        const afterTest = await identity.execute('teams.identity.connections.list', { v: 1, teamId: null });
        const testedConnection = afterTest.ok && afterTest.value.items.find(item => item.id === company.id);
        if (!testedConnection) throw new Error('The App could not read the tested WorkOS connection');
        const enabled = await identity.execute('teams.identity.connections.enable', {
            ...connectionRef, expectedRevision: testedConnection.revision,
        });
        expect(enabled).toMatchObject({ ok: true, value: { connection: { enabled: true } } });
        if (!enabled.ok) throw new Error('The App could not enable the WorkOS connection');
        const disabled = await identity.execute('teams.identity.connections.disable', {
            ...connectionRef, expectedRevision: enabled.value.connection.revision,
        });
        expect(disabled).toMatchObject({ ok: true, value: { connection: { enabled: false } } });
        if (!disabled.ok) throw new Error('The App could not disable the WorkOS connection');
        expect(workosConnectionPresent).toBe(true);
        const reenabled = await identity.execute('teams.identity.connections.enable', {
            ...connectionRef, expectedRevision: disabled.value.connection.revision,
        });
        expect(reenabled).toMatchObject({ ok: true, value: { connection: { enabled: true,
            externalReference: { organizationId, connectionId: workosConnectionId },
        } } });
        if (!reenabled.ok) throw new Error('The App could not re-enable the WorkOS connection');

        if (ending === 'close connecting Account') {
            // Another owner already administers this Home so the connecting owner may close their Account.
            await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
            const close = await homeApi.inject({ method: 'POST', url: ACCOUNT_ERASURE_HTTP_PATH_V1,
                payload: { confirmation: 'DELETE' }, headers: { authorization: `Bearer ${token}` } });
            expect(close.statusCode, close.body).toBe(200);
            expect(close.json()).toMatchObject({ status: 'deleted', unconfirmedExternalSteps: [] });
            await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        }

        const publicEntry = await homeApi.inject({ method: 'POST', url: '/v1/auth/entry',
            payload: { v: 1, scope: { kind: 'home' } } });
        expect(publicEntry.statusCode, publicEntry.body).toBe(200);
        const signInPage = AuthEntryProjectionV1Schema.parse(publicEntry.json());
        if (signInPage.state !== 'ready') throw new Error('The Home sign-in page was unavailable');
        const signIn = signInPage.actions.find(action => action.kind === 'authenticate' && action.methodId === providerId
            && action.action === 'provision');
        expect(signIn, JSON.stringify(signInPage.actions)).toMatchObject({ presentation: { providerKind: 'workos_sso', displayName } });
        if (signIn?.kind !== 'authenticate') throw new Error('The Home sign-in page did not offer company SSO');
        const { getAuthProvider } = await import('../../../../../ui/sources/auth/providers/registry');
        const companyProvider = getAuthProvider(signIn.methodId, signIn.presentation);
        if (!companyProvider) throw new Error('The App could not open company SSO');
        const requestHome = async (path: string, init?: RequestInit): Promise<Response> => {
            const answer = await homeApi.inject({ method: init?.method === 'POST' ? 'POST' : 'GET', url: path,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: init?.body == null ? undefined : String(init.body) });
            return new Response(answer.body, { status: answer.statusCode, headers: { 'content-type': 'application/json' } });
        };
        const { deriveAccountSigningPublicKey } = await import('../../../../../ui/sources/auth/flows/challenge');
        const signingSecret = randomBytes(32);
        const proof = randomBytes(32).toString('base64url');
        const beginCompanySignIn = (secret: Uint8Array, challengeProof: string) => companyProvider.getExternalAuthUrl({ mode: 'keyed',
            publicKey: encodeBase64(deriveAccountSigningPublicKey(secret)),
            proofHash: createHash('sha256').update(challengeProof).digest('hex'),
        }, { signIn: true, request: requestHome, target: { serverId: scope.serverId, serverUrl: homeOrigin } });
        const start = await beginCompanySignIn(signingSecret, proof);
        const { callbackPath, browserCookie, returnedAttempt, setCookie, providerStart } = await returnFromWorkos(start.url);
        for (const beforeReturn of [start.url, setCookie, providerStart.href]) {
            expect(beforeReturn).not.toContain('attemptDigest');
            expect(beforeReturn).not.toContain('returnValue');
            expect(beforeReturn).not.toContain(returnedAttempt);
        }

        const secondStart = new URL((await beginCompanySignIn(randomBytes(32), randomBytes(32).toString('base64url'))).url);
        const secondLaunch = await homeApi.inject({ method: 'GET', url: secondStart.pathname + secondStart.search });
        expect(secondLaunch.statusCode, secondLaunch.body).toBe(303);
        const secondSetCookie = secondLaunch.headers['set-cookie'];
        const secondCookie = Array.isArray(secondSetCookie) ? secondSetCookie[0] : secondSetCookie;
        if (!secondCookie) throw new Error('The Home did not bind the second browser attempt');
        expect(secondCookie.split(';')[0]).not.toBe(browserCookie);

        await homeApi.close();
        homeApi = createHomeApi();
        const otherBrowser = await homeApi.inject({ method: 'GET', url: callbackPath, headers: { cookie: secondCookie.split(';')[0] } });
        expect(new URL(String(otherBrowser.headers.location)).searchParams.get('error')).toBe('invalid_state');
        const resumed = await homeApi.inject({ method: 'GET', url: callbackPath, headers: { cookie: browserCookie } });
        expect(resumed.statusCode, resumed.body).toBe(302);
        const appReturn = new URL(String(resumed.headers.location));
        expect(appReturn.protocol).toBe('happier:');
        expect(resolveNativeAppLinkHref(appReturn.href)?.split('?')[0]).toBe(`/oauth/${providerId}`);
        expect(start.desktopAttemptId).toBeTruthy();
        expect(appReturn.searchParams.get('desktopAttemptId')).toBe(start.desktopAttemptId);
        const pending = appReturn.searchParams.get('pending');
        expect(pending).toBeTruthy();
        if (!pending) throw new Error('The App did not receive a sign-in continuation');
        expect(appReturn.href).not.toContain(providerAccessToken);
        const repeatedBrowserReturn = await homeApi.inject({ method: 'GET', url: callbackPath, headers: { cookie: browserCookie } });
        expect(new URL(String(repeatedBrowserReturn.headers.location)).searchParams.get('error')).toBe('invalid_state');
        const { finalizeKeyedExternalOAuth } = await import('../../../../../ui/sources/auth/flows/finalizeKeyedExternalOAuth');
        const finalizeSignIn = (continuation: string) => finalizeKeyedExternalOAuth({
            providerId, pending: { pending: continuation, proof, username: 'company-user' }, secret: signingSecret,
            expectedAudience: { origin: homeOrigin, serverIdentityId: homeId }, credentialKind: 'account',
            bootstrapping: true, request: requestHome, ownsCustody: async () => true,
        });
        const finalized = await finalizeSignIn(pending);
        const signedIn = await finalized.json();
        expect(finalized.status, JSON.stringify(signedIn.error)).toBe(200);
        expect(signedIn).toMatchObject({ success: true, accountCreated: true, token: expect.any(String) });
        const member = await auth.verifyToken(signedIn.token);
        if (!member?.userId) throw new Error('The App received a session for an unknown Account');
        expect(member.userId).not.toBe(accountId);
        await expect(db.accountIdentity.findFirst({ where: { accountId: member.userId, provider: providerId } }))
            .resolves.toMatchObject({ providerUserId: providerProfileId, providerLogin: 'company-user@example.test' });

        const homeData = JSON.stringify({ homeMessages, replay: replay.body, storedSettings, storedConnection });
        expect(homeData).not.toContain(apiKey);
        expect(homeData).not.toContain(portalUrl);
        if (ending === 'rotate and remove platform key') {
            if (saved.kind !== 'succeeded' || !saved.value.workosBroker?.binding) throw new Error('Expected a bound platform');
            const binding = saved.value.workosBroker.binding;
            await db.homeGovernancePolicy.update({ where: { id: 'home' }, data: {
                teamProviderPolicy: { v: 1, allowedTeamProviderKinds: ['workos_sso'], teamJitAllowed: true,
                    approvedGitHubEnterpriseOrigins: [] },
            } });
            const teams = [];
            for (const suffix of ['a', 'b']) {
                const teamName = 'Team ' + suffix;
                const { id: teamId } = await db.team.create({ data: { name: teamName, admissionMode: 'jit' } });
                await db.teamMembership.create({ data: { teamId, accountId, role: 'owner' } });
                const upstream = { organizationId: 'org_team_' + suffix, connectionId: 'conn_team_' + suffix };
                teamOrganizations.set('happier:' + homeId + ':team:' + teamId, upstream);
                const draft = await identity.execute('teams.identity.workos.connection.create', { v: 1, teamId, displayName: teamName });
                if (!draft.ok) throw new Error(draft.failure.code);
                const { connection: teamConnection } = draft.value;
                const ref = { v: 1 as const, teamId, connectionId: teamConnection.id };
                const portal = await identity.executeWorkosAdminPortal({ ...ref, intent: 'sso' }, {
                    binding: teamConnection.workosBroker, displayName: teamName,
                });
                expect(portal).toEqual({ ok: true, value: { url: portalUrl } });
                const readConnection = async () => {
                    const listed = await identity.execute('teams.identity.connections.list', { v: 1, teamId });
                    const current = listed.ok && listed.value.items.find(item => item.id === ref.connectionId);
                    if (!current) throw new Error('Expected the Team connection');
                    return current;
                };
                const linked = await readConnection();
                const selected = await identity.execute('teams.identity.workos.connection.set', {
                    ...ref, expectedRevision: linked.revision, workosConnectionId: upstream.connectionId,
                }, { workosBinding: linked.workosBroker });
                if (!selected.ok) throw new Error(selected.failure.code);
                const { connection } = selected.value;
                const callbackUrl = homeOrigin + '/v1/oauth/' + connection.provider.id + '/callback';
                const started = await identity.execute('teams.identity.connections.test.start', {
                    ...ref, expectedRevision: connection.revision,
                });
                if (!started.ok) throw new Error(started.failure.code);
                signingInTo = upstream;
                const attempt = await returnFromWorkos(started.value.authorizeUrl, callbackUrl);
                const callback = await homeApi.inject({ method: 'GET', url: attempt.callbackPath, headers: { cookie: attempt.browserCookie } });
                const resultHandle = new URL(String(callback.headers.location)).searchParams.get('resultHandle');
                if (!resultHandle) throw new Error('Expected a verified Team sign-in');
                await expect(identity.execute('teams.identity.connections.test.consume', { ...ref, resultHandle }))
                    .resolves.toMatchObject({ ok: true });
                const enabled = await identity.execute('teams.identity.connections.enable', {
                    ...ref, expectedRevision: (await readConnection()).revision,
                });
                expect(enabled).toMatchObject({ ok: true, value: { connection: { enabled: true } } });
                await db.team.update({ where: { id: teamId }, data: {
                    authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'team_connection', connectionId: ref.connectionId }] },
                } });
                teams.push({ ref, providerId: connection.provider.id, callbackUrl, upstream, secret: randomBytes(32),
                    userId: undefined as string | undefined, username: 'team-user-' + suffix });
            }
            signingInTo = { organizationId, connectionId: workosConnectionId };

            const beginTeamSignIn = (team: (typeof teams)[number], teamProof: string) => {
                const query = new URLSearchParams({
                    mode: 'keyed', purpose: 'team_admission', origin: 'team', teamId: team.ref.teamId,
                    connectionId: team.ref.connectionId, publicKey: encodeBase64(deriveAccountSigningPublicKey(team.secret)),
                    proofHash: createHash('sha256').update(teamProof).digest('hex'),
                });
                return requestHome('/v1/auth/external/' + team.providerId + '/params?' + query);
            };
            const verifyTeamSignIn = async () => {
                for (const team of teams) {
                    const teamProof = randomBytes(32).toString('base64url');
                    const start = await beginTeamSignIn(team, teamProof);
                    const startResult = await start.json();
                    expect(start.status, JSON.stringify(startResult)).toBe(200);
                    signingInTo = team.upstream;
                    const attempt = await returnFromWorkos(startResult.url, team.callbackUrl);
                    const callback = await homeApi.inject({ method: 'GET', url: attempt.callbackPath, headers: { cookie: attempt.browserCookie } });
                    const location = new URL(String(callback.headers.location));
                    const pending = location.searchParams.get('pending');
                    if (!pending) throw new Error('Team sign-in failed: ' + location.searchParams.get('error'));
                    const finalized = await finalizeKeyedExternalOAuth({
                        providerId: team.providerId, pending: { pending, proof: teamProof, username: team.username }, secret: team.secret,
                        expectedAudience: { origin: homeOrigin, serverIdentityId: homeId }, credentialKind: 'account',
                        bootstrapping: true, request: requestHome, ownsCustody: async () => true,
                    });
                    const result = await finalized.json();
                    expect(finalized.status, JSON.stringify(result.error)).toBe(200);
                    const session = await auth.verifyToken(result.token);
                    if (!session) throw new Error('Expected a Team session');
                    if (team.userId) expect(session.userId).toBe(team.userId);
                    team.userId = session.userId;
                    await expect(db.teamMembership.findFirst({
                        where: { teamId: team.ref.teamId, accountId: session.userId },
                    })).resolves.toMatchObject({ status: 'active' });
                }
                signingInTo = { organizationId, connectionId: workosConnectionId };
            };

            let currentSettings = saved.value;
            const update = (replacement: string, requestedClientId = clientId) => setHomeSettings({
                scope, currentSettings, expectedRevision: currentSettings.revision,
                values: { WORKOS_CLIENT_ID: requestedClientId }, secrets: { WORKOS_API_KEY: { replace: replacement } },
            });
            const keyRows = async () => (await storage.database.query<{ entry_digest: string; sealed: boolean }>(
                "SELECT entry_digest, envelope IS NOT NULL AS sealed FROM broker_credential_binding WHERE scope->>'authenticationModeId' = $1 ORDER BY entry_digest",
                [WORKOS_BROKER_KEY_MODE],
            )).rows;
            const initialRows = await keyRows();
            expect(initialRows).toEqual([{ entry_digest: binding.entryDigest, sealed: true }]);
            const beforeMismatch = observedKeys.length;
            expect(await update(newKey, 'client_different')).toMatchObject({ kind: 'failed', failure: { code: 'revision_conflict' } });
            expect(observedKeys).toHaveLength(beforeMismatch);
            expect(await keyRows()).toEqual(initialRows);
            expect(await update(refusedKey)).toMatchObject({ kind: 'failed', failure: { code: 'workos_platform_unavailable' } });
            expect(observedKeys.slice(beforeMismatch)).toEqual([refusedKey]);
            expect(await keyRows()).toEqual(initialRows);
            await returnFromWorkos((await beginCompanySignIn(signingSecret, proof)).url);
            expect(observedKeys.at(-1)).toBe(apiKey);

            await verifyTeamSignIn();
            lostReplacementAnswer = true;
            const lost = await update(newKey).catch(() => null);
            expect(lost?.kind ?? 'no answer').not.toBe('succeeded');
            expect(lostReplacementAnswer).toBe(false);
            const rotated = await update(newKey);
            expect(rotated).toMatchObject({ kind: 'succeeded', value: { workosBroker: { binding: {
                ...binding, entryDigest: expect.not.stringMatching(binding.entryDigest),
            } } } });
            if (rotated.kind !== 'succeeded' || !rotated.value.workosBroker?.binding) throw new Error('Expected the first replacement');
            const firstReplacement = rotated.value.workosBroker.binding;
            currentSettings = rotated.value;
            expect((await keyRows()).filter(row => row.sealed)).toHaveLength(1);
            expect(await keyRows()).toContainEqual({ entry_digest: binding.entryDigest, sealed: false });
            expectedKey = newKey;
            const afterReplacement = observedKeys.length;
            await homeApi.close();
            homeApi = createHomeApi();
            const next = await returnFromWorkos((await beginCompanySignIn(signingSecret, proof)).url);
            const nextCallback = await homeApi.inject({ method: 'GET', url: next.callbackPath, headers: { cookie: next.browserCookie } });
            const nextPending = new URL(String(nextCallback.headers.location)).searchParams.get('pending');
            if (!nextPending) throw new Error('The rotated platform did not return a sign-in continuation');
            const signedInAgain = await finalizeSignIn(nextPending);
            const nextSession = await signedInAgain.json();
            expect(signedInAgain.status, JSON.stringify(nextSession.error)).toBe(200);
            expect(nextSession).toMatchObject({ success: true, token: expect.any(String) });
            await expect(auth.verifyToken(nextSession.token)).resolves.toMatchObject({ userId: member.userId });
            expect(observedKeys.slice(afterReplacement)).toEqual([newKey]);

            const pinnedLinks = await db.teamIdentityConnection.findMany({
                where: { id: { in: [company.id, ...teams.map(team => team.ref.connectionId)] } },
                orderBy: { id: 'asc' }, select: { externalReference: true },
            });
            await verifyTeamSignIn();
            const twice = await update(nextKey);
            expect(twice).toMatchObject({ kind: 'succeeded', value: { workosBroker: { binding: {
                ...binding, entryDigest: expect.not.stringMatching(firstReplacement.entryDigest),
            } } } });
            if (twice.kind !== 'succeeded' || !twice.value.workosBroker?.binding) throw new Error('Expected the second replacement');
            const latest = twice.value.workosBroker.binding;
            expect((await keyRows()).filter(row => row.sealed)).toEqual([{ entry_digest: latest.entryDigest, sealed: true }]);
            expectedKey = nextKey;
            await verifyTeamSignIn();
            const second = await returnFromWorkos((await beginCompanySignIn(signingSecret, proof)).url);
            const secondCallback = await homeApi.inject({ method: 'GET', url: second.callbackPath, headers: { cookie: second.browserCookie } });
            expect(new URL(String(secondCallback.headers.location)).searchParams.get('pending')).toBeTruthy();
            await expect(db.teamIdentityConnection.findMany({
                where: { id: { in: [company.id, ...teams.map(team => team.ref.connectionId)] } },
                orderBy: { id: 'asc' }, select: { externalReference: true },
            })).resolves.toEqual(pinnedLinks);

            const cleared = await setHomeSettings({ scope, currentSettings: twice.value, expectedRevision: twice.value.revision,
                values: { WORKOS_CLIENT_ID: null }, secrets: { WORKOS_API_KEY: { clear: true } },
            });
            expect(cleared).toMatchObject({ kind: 'succeeded', value: { workosBroker: { binding: null } } });
            expect((await keyRows()).filter(row => row.sealed)).toEqual([]);
            const afterClear = await identity.execute('teams.identity.connections.list', { v: 1, teamId: null });
            expect(afterClear).toMatchObject({ ok: true, value: { items: expect.arrayContaining([expect.objectContaining({ id: company.id })]) } });
            const beforeRefusal = observedKeys.length;
            const beginForStatus = async () => homeApi.inject({
                method: 'GET', url: '/v1/auth/external/' + providerId + '/params?' + new URLSearchParams({
                    publicKey: encodeBase64(deriveAccountSigningPublicKey(signingSecret)),
                    proofHash: createHash('sha256').update(proof).digest('hex'),
                }),
            });
            expect((await beginForStatus()).json()).toMatchObject({ error: 'unsupported-provider' });
            for (const team of teams) {
                const refused = await beginTeamSignIn(team, randomBytes(32).toString('base64url'));
                expect(await refused.json()).toMatchObject({ error: 'unsupported-provider' });
            }
            expect(observedKeys).toHaveLength(beforeRefusal);
            const fresh = await setHomeSettings({ scope,
                expectedRevision: cleared.kind === 'succeeded' ? cleared.value.revision : saved.value.revision,
                currentSettings: cleared.kind === 'succeeded' ? cleared.value : saved.value,
                values: { WORKOS_CLIENT_ID: clientId }, secrets: { WORKOS_API_KEY: { replace: newKey } },
            });
            expect(fresh).toMatchObject({ kind: 'succeeded', value: { workosBroker: { binding: {
                clientId, entryDigest: expect.not.stringMatching(latest.entryDigest),
            } } } });
            const beforeForeign = observedKeys.length;
            expect((await beginForStatus()).json()).toMatchObject({ error: 'workos_platform_unavailable' });
            for (const team of teams) {
                const refused = await beginTeamSignIn(team, randomBytes(32).toString('base64url'));
                expect(await refused.json()).toMatchObject({ error: 'workos_platform_unavailable' });
            }
            expect(observedKeys).toHaveLength(beforeForeign);
            expect(JSON.stringify(homeMessages)).not.toContain(newKey);
            expect(JSON.stringify(homeMessages)).not.toContain(nextKey);
            return;
        }
        if (ending === 'close connecting Account') {
            expect(workosConnectionPresent).toBe(true);
            return;
        }

        const removalPreview = await identity.execute('teams.identity.connections.remove.preview', {
            ...connectionRef, expectedRevision: reenabled.value.connection.revision,
        });
        expect(removalPreview).toMatchObject({ ok: true, value: { canRemove: true } });
        if (!removalPreview.ok) throw new Error('The App could not preview WorkOS removal');
        const removal = removalPreview.value.connection;
        if (removal.externalReference.kind !== 'workos_sso' || !removal.externalReference.connectionId) {
            throw new Error('The App did not receive the exact WorkOS removal target');
        }
        const { Modal } = await import('../../../../../ui/sources/modal');
        const dismissConfirmationHost = Modal.registerProvider({
            // Supply the person's answer at the dialog host. The App still builds its real removal review.
            showModal: modal => {
                expect(modal).toMatchObject({ type: 'custom', chrome: { testID: 'actions.confirmation-review.modal' } });
                if (modal.type !== 'custom') throw new Error('The App did not present a removal review');
                const answer: unknown = modal.props?.onAnswer;
                if (typeof answer !== 'function') throw new Error('The App review did not accept a confirmation');
                queueMicrotask(() => answer(true));
                return 'workos-app-removal-review';
            },
            hideModal() {},
            hideAllModals() {},
            updateCustomModalProps() {},
        });
        try {
            const removed = await identity.execute('teams.identity.connections.remove', {
                ...connectionRef, expectedRevision: removal.revision,
            }, { workosBinding: removal.workosBroker, workosRemovalConnectionId: removal.externalReference.connectionId });
            expect(removed).toEqual({ ok: true, value: { outcome: 'removed' } });
        } finally {
            dismissConfirmationHost();
        }
        expect(providerCalls.slice(providerCallsBeforeLifecycle)).toEqual([
            'GET /connections', 'GET /connections', 'POST /sso/token', 'GET /connections', 'GET /connections',
            'POST /sso/token', 'GET /connections', 'DELETE /connections/' + workosConnectionId,
        ]);
        await expect(db.teamIdentityConnection.findUnique({ where: { id: company.id } })).resolves.toBeNull();
        const afterRemoval = await homeApi.inject({ method: 'POST', url: '/v1/auth/entry',
            payload: { v: 1, scope: { kind: 'home' } } });
        const remainingSignIn = AuthEntryProjectionV1Schema.parse(afterRemoval.json());
        expect(remainingSignIn.state).toBe('ready');
        if (remainingSignIn.state === 'ready') {
            expect(remainingSignIn.actions).not.toContainEqual(expect.objectContaining({ methodId: providerId }));
        }
    } finally {
        await connection?.dispose();
        vi.restoreAllMocks();
        await homes.reset();
        await homeApi.close();
        await broker?.close();
        await storage.close();
        await home.close();
    }
}, 120_000);
