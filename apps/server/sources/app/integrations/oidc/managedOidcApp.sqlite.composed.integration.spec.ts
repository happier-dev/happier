import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { BrokerScopedEntrySubmissionV1Schema } from '@happier-dev/protocol/broker/brokerEntryV1';
import { BROKER_ENTRIES_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1, MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1,
    MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1,
} from '@happier-dev/protocol/identity/providersActionIdsV1';
import { ManagedOidcProviderConfigV1Schema } from '@happier-dev/protocol/identity/providers';
import { TEAM_IDENTITY_ACTION_PATHS_V1 } from '@happier-dev/protocol/actions';
import { registerTeamIdentityRoutes } from '@/app/teams/identity/registerTeamIdentityRoutes';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { homeGovernanceRoutes } from '@/app/api/routes/home/homeGovernanceRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readIdentityProviderInstanceInTx } from '@/app/auth/providers/managed/identityProviderInstanceLifecycle';
import { submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { BrokerSignInStartedV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('react-native', async original => {
    const module = await original<typeof import('react-native')>();
    return { ...module, Platform: { ...module.Platform, OS: 'ios' } };
});
vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

it.each(['secret replacement', 'rule changes'] as const)('exchanges a Team’s App-managed private OpenID credentials through %s', async (scenario) => {
    // The second Home is run by its owner, with its own private service.
    const homeOrigin = scenario === 'secret replacement' ? 'https://api.happier.dev' : 'https://home.example.test';
    const appOrigin = 'https://app.example';
    const brokerOrigin = 'https://private.example';
    const issuer = 'https://id.example/realm';
    const secret = 'issuer-fixture-original';
    const rotated = 'issuer-fixture-replacement';
    const teamConnectionPath = TEAM_IDENTITY_ACTION_PATHS_V1['teams.identity.connections.create'];
    const submitToken = randomBytes(32).toString('base64url');
    const config = ManagedOidcProviderConfigV1Schema.parse({
        v: 1, kind: 'oidc', issuer, clientId: 'team-login', clientAuthenticationMethod: 'client_secret_post',
        scopes: 'openid profile email', httpTimeoutSeconds: 30,
        claims: { login: 'preferred_username', email: 'email', groups: 'groups' },
        allow: { usersAllowlist: [], emailDomains: [], groupsAny: ['Engineering'], groupsAll: [] },
        fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null },
    });
    const harness = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, initFiles: true,
        tempDirPrefix: 'broker-oidc-app-', env: {
            HAPPIER_CANONICAL_SERVER_URL: homeOrigin, HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        },
    });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const home = createAuthenticatedTestApp({ authentication: 'real' });
    homeGovernanceRoutes(home);
    registerHomeBrokerRoutes(home);
    registerTeamIdentityRoutes(home);
    let brokerStorage: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = { token };
        const team = await db.team.create({ data: { name: 'Team A' } });
        const other = await db.team.create({ data: { name: 'Team B' } });
        for (const teamId of [team.id, other.id]) {
            await db.teamMembership.create({ data: { teamId, accountId, role: 'owner' } });
        }
        await db.homeGovernancePolicy.create({ data: { id: 'home', teamProviderPolicy: {
            v: 1, allowedTeamProviderKinds: ['oidc'], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [],
        } } });
        const owner = { kind: 'team' as const, teamId: team.id };
        await homes.addHome({ name: 'Cloud Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: 'plain', teamsEnabled: true });

        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const keyId = 'oidc-test-key';
        const pin = { v: 1 as const, homeOrigin, homeId, brokerId: 'oidc-app-broker', proofLifetimeMs: 55_000,
            wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
            callbackUrl: brokerOrigin + '/v1/broker/oauth/callback',
            appCallbackUrl: appOrigin + '/oauth/connected-account/callback',
        };
        const appConfig = await import('../../../../../ui/sources/sync/runtime/appConfig');
        vi.spyOn(appConfig, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });
        brokerStorage = await createBrokerTestDatabase();
        const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const jwk = { ...key.publicKey.export({ format: 'jwk' }), kid: 'test-issuer', alg: 'RS256', use: 'sig' };
        const exchanges: string[] = [];
        const codes = new Map<string, { nonce: string; challenge: string; secret: string; email: string; groups: string[] }>();
        broker = await createPrivateDeploymentBroker({
            databaseUrl: brokerStorage.url, brokerId: pin.brokerId, proofLifetimeMs: pin.proofLifetimeMs,
            key: { keyId, publicKey, privateKey }, submissionTokens: [{ homeId, token: submitToken }],
            oauthCallbackUrl: pin.callbackUrl, oauthAppCallbackUrl: pin.appCallbackUrl,
            resolveProviderAddresses: async () => ['1.1.1.1'],
            async fetchProvider(target, init) {
                const url = new URL(String(target));
                if (url.pathname === '/realm/.well-known/openid-configuration') return Response.json({
                    issuer, authorization_endpoint: 'https://id.example/authorize', token_endpoint: 'https://id.example/token',
                    jwks_uri: 'https://id.example/jwks', response_types_supported: ['code'],
                    authorization_response_iss_parameter_supported: true,
                    code_challenge_methods_supported: ['S256'], id_token_signing_alg_values_supported: ['RS256'],
                });
                if (url.pathname === '/jwks') return Response.json({ keys: [jwk] });
                expect(url.pathname).toBe('/token');
                const form = new URLSearchParams(await new Request(url, { method: 'POST', body: init?.body }).text());
                const code = form.get('code')!;
                const expected = codes.get(code);
                if (!expected) throw new Error('Unexpected authorization code');
                expect(form.get('client_secret')).toBe(expected.secret);
                expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(expected.challenge);
                exchanges.push(code);
                const now = Math.floor(Date.now() / 1000);
                const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: jwk.kid })).toString('base64url');
                const body = Buffer.from(JSON.stringify({
                    iss: issuer, aud: config.clientId, sub: 'oidc-user', nonce: expected.nonce, exp: now + 60, iat: now,
                    preferred_username: 'member', email: expected.email, email_verified: true, groups: expected.groups,
                })).toString('base64url');
                const tokenData = header + '.' + body;
                const idToken = tokenData + '.' + sign('sha256', Buffer.from(tokenData), key.privateKey).toString('base64url');
                return Response.json({ token_type: 'Bearer', access_token: 'issuer-access-token', id_token: idToken });
            },
        });
        const privateApp = broker.app;
        let loseWithdrawalReply = false;
        let refuseOldWithdrawal: (() => Promise<Response>) | undefined;
        let pendingWithdrawal: { entered: () => void; delivery: Promise<void> } | undefined;
        const fetchOutside = globalThis.fetch.bind(globalThis);
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== brokerOrigin) return fetchOutside(input, init);
            if (url.pathname === BROKER_WITHDRAW_ENTRY_PATH_V1 && pendingWithdrawal) {
                const held = pendingWithdrawal;
                pendingWithdrawal = undefined;
                held.entered();
                await held.delivery;
                throw new Error('The withdrawal request did not reach the private service');
            }
            if (refuseOldWithdrawal && url.pathname === BROKER_WITHDRAW_ENTRY_PATH_V1) {
                return await refuseOldWithdrawal();
            }
            const answer = await privateApp.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            if (loseWithdrawalReply && url.pathname === BROKER_WITHDRAW_ENTRY_PATH_V1 && answer.statusCode === 200) {
                loseWithdrawalReply = false;
                throw new Error('Lost the withdrawal reply after the private service completed it');
            }
            return new Response(answer.body, { status: answer.statusCode,
                headers: { 'cache-control': String(answer.headers['cache-control'] ?? '') } });
        });

        const messages: string[] = [];
        const enrolledEntries: unknown[] = [];
        let loseSecretSaveReply = false;
        const connect = (accountId: string, credentials: { token: string }) =>
            restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId,
                accountId, credentials, configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
                    const url = new URL(String(input));
                    if (!url.pathname.startsWith('/v1/identity/providers/')
                        && url.pathname !== teamConnectionPath.replace(':teamId', team.id)
                        && url.pathname !== HOME_BROKER_ENTRIES_PATH_V1 && url.pathname !== HOME_BROKER_PERMISSIONS_PATH_V1) {
                        return homes.request(input, init);
                    }
                    const payload = init?.body == null ? undefined : String(init.body);
                    if (url.pathname === HOME_BROKER_ENTRIES_PATH_V1 && payload) enrolledEntries.push(JSON.parse(payload));
                    const answer = await home.inject({ method: 'POST', url: url.pathname,
                        headers: Object.fromEntries(new Headers(init?.headers)), payload });
                    messages.push(JSON.stringify({ payload, output: answer.body }));
                    if (loseSecretSaveReply && url.pathname === '/v1/identity/providers/secret/replace' && answer.statusCode === 200) {
                        loseSecretSaveReply = false;
                        throw new TypeError('Lost the response after the Home saved the secret');
                    }
                    return new Response(answer.body, { status: answer.statusCode, headers: { 'content-type': 'application/json' } });
                },
            });
        connection = await connect(accountId, credentials);
        const { createManagedIdentityProviderClient } = await import('../../../../../ui/sources/components/settings/home/identity/managedIdentityProviderClient');
        const { createIdentityAdministrationClient } = await import('../../../../../ui/sources/components/settings/teams/identity/identityAdministrationClient');
        const { TEAM_OIDC_CONNECTION_CREATE, teamOidcSetupSubmit } = await import('../../../../../ui/sources/components/settings/teams/identity/teamIdentitySetup');
        const scope = { serverId: connection.serverId, accountId };
        const client = createManagedIdentityProviderClient(scope);
        const identityClient = createIdentityAdministrationClient(scope);
        const setup = teamOidcSetupSubmit(identityClient, team.id, {
            allowedUsers: 'member', allowedEmailDomains: 'example.test', groupsAny: 'Engineering', groupsAll: 'engineering',
        });
        await homes.setActionPolicy(connection.serverId,
            [MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1, MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1,
                MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1, TEAM_OIDC_CONNECTION_CREATE,
                'identity.providers.update'], 'ui', 'allowed');
        const submitted = { ...config, allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] } };
        const saved = await setup.createProvider(client, { owner, displayName: 'Team sign-in', config: submitted, clientSecret: secret }, {});
        expect(saved.kind, JSON.stringify(saved)).toBe('succeeded');
        if (saved.kind !== 'succeeded' || !saved.value.brokerCredential) throw new Error('Expected the saved private reference');
        const teamConnection = await setup.connectProvider(saved.value);
        if (!teamConnection.ok) throw new Error(JSON.stringify(teamConnection));
        const { OIDC_BROKER_ACTIONS, projectOidcBrokerSignInBinding } = await import('@happier-dev/protocol/identity/oidcBrokerV1');
        const { resolveManagedOidcBrokerSignIn } = await import('@/app/auth/providers/managed/managedOidcBrokerHome');
        const { id, brokerCredential } = saved.value;
        const signedAllow = {
            usersAllowlist: ['member'], emailDomains: ['example.test'], groupsAny: ['engineering'], groupsAll: ['engineering'],
        };
        expect(enrolledEntries).toHaveLength(1);
        const signedEntry = BrokerScopedEntrySubmissionV1Schema.parse(enrolledEntries[0]);
        expect(signedEntry.entry.settings).toMatchObject({
            signIn: { [OIDC_BROKER_ACTIONS.signIn]: { binding: { allow: signedAllow } } },
        });
        expect(saved.value.secret).toEqual({ configured: true, health: 'configured' });
        await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
            encryptedSecrets: null, config: { brokerCredential },
        });

        const getFlow = async () => {
            const resolved = await inReadSnapshot(tx => readIdentityProviderInstanceInTx(tx, { id, owner }));
            if (resolved.status !== 'ready') throw new Error('Expected stored Team provider');
            const flow = resolveManagedOidcBrokerSignIn(resolved.instance, homeOrigin);
            if (!flow) throw new Error('Expected the stored browser exchange');
            return flow;
        };
        const signal = new AbortController().signal;
        const { v, brokerId, entryDigest, permission } = brokerCredential;
        const crossTeam = await submitPrivateBrokerRequestWithStatus(BROKER_ENTRIES_PATH_V1, {
            v, brokerId, homeId, entryDigest, permission, actionId: OIDC_BROKER_ACTIONS.signIn,
            kind: 'signIn.start', owner: { kind: 'team', teamId: other.id }, binding: projectOidcBrokerSignInBinding(config),
        }, BrokerSignInStartedV1Schema, signal);
        expect(crossTeam.status).toBe(403);
        async function signIn(code: string, password: string, email = 'member@example.test', membership: 'allowed' | 'denied' = 'allowed', groups = ['engineering']) {
            const flow = await getFlow();
            const started = await flow.start(signal);
            expect(started.status).toBe(201);
            if (!started.body.ok) throw new Error(started.body.errorCode);
            const authorization = new URL(started.body.authorizationUrl);
            const nonce = authorization.searchParams.get('nonce')!;
            const challenge = authorization.searchParams.get('code_challenge')!;
            const state = authorization.searchParams.get('state')!;
            const redirect = authorization.searchParams.get('redirect_uri')!;
            expect(redirect).toBe(brokerCredential.callbackUrl);
            codes.set(code, { nonce, challenge, secret: password, email, groups });
            const callback = await privateApp.inject({
                method: 'GET', url: new URL(redirect).pathname + '?' + new URLSearchParams({ code, state, iss: issuer }),
            });
            expect(callback.headers.location).toBe(flow.returnUrl + '?attemptDigest=' + started.body.attemptDigest);
            const result = await flow.read(started.body, signal);
            expect(result.body).toMatchObject({ ok: true, membership, identity: { issuer, subject: 'oidc-user', login: 'member' } });
            expect(JSON.stringify(result.body)).not.toContain('issuer-access-token');
        }
        await signIn('outside-team-domain', secret, 'member@other.test', 'denied');
        await signIn('first-code', secret);
        expect(saved.value.config.allow).toEqual(signedAllow);
        expect(teamConnection.value.connection.settings).toEqual({
            v: 1, kind: 'oidc', allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [],
        });
        expect(teamConnection.value.connection.provider.id).toBe(id);
        const { oidcAllowFromConnectionSettings, connectionSettingsFromDraft } = await import(
            '../../../../../ui/sources/components/settings/teams/identity/teamIdentitySetup'
        );
        const changedAllow = oidcAllowFromConnectionSettings(connectionSettingsFromDraft({
            allowedUsers: 'member', allowedEmailDomains: 'other.test', groupsAny: 'engineering', groupsAll: 'engineering',
        }));
        const refused = await client.execute('identity.providers.update', {
            id, owner, expectedRevision: saved.value.revision, config: { ...saved.value.config, allow: changedAllow },
        });
        expect(refused).toMatchObject({ kind: 'failed', failure: { code: 'identity_provider_credential_required' } });
        await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
            revision: saved.value.revision, config: { allow: signedAllow, brokerCredential },
        });
        await expect(db.teamIdentityConnection.findUniqueOrThrow({ where: { id: teamConnection.value.connection.id } })).resolves.toMatchObject({
            revision: teamConnection.value.connection.revision, settings: teamConnection.value.connection.settings,
        });

        if (scenario === 'rule changes') {
            const member = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
            const identity = await db.accountIdentity.create({ data: {
                accountId: member.id, provider: id, providerUserId: 'oidc-user', providerLogin: 'member',
                profile: { sub: 'oidc-user' },
            } });
            const priorFlow = await getFlow();
            const updatedRules = { ...saved.value.config, allow: { ...signedAllow, groupsAny: ['operations'] } };
            const updated = await client.execute('identity.providers.update', {
                owner, id, expectedRevision: saved.value.revision, config: updatedRules, clientSecret: rotated,
            }, { currentProvider: saved.value });
            expect(updated.kind, JSON.stringify(updated)).toBe('succeeded');
            if (updated.kind !== 'succeeded' || !updated.value.brokerCredential) throw new Error('Expected the updated private reference');
            expect(updated.value).toMatchObject({ id, config: { allow: { groupsAny: ['operations'] } },
                revision: saved.value.revision + 1, brokerCredential: { owner, returnUrl: brokerCredential.returnUrl } });
            expect(updated.value.previousCredentialWithdrawal).toBeUndefined();
            expect(updated.value.brokerCredential.entryDigest).not.toBe(brokerCredential.entryDigest);
            const fresh = BrokerScopedEntrySubmissionV1Schema.parse(enrolledEntries[1]);
            expect(fresh.entry).toMatchObject({ owner, ref: { accountId: id }, settings: {
                signIn: { [OIDC_BROKER_ACTIONS.signIn]: { binding: { allow: updatedRules.allow }, returnUrl: brokerCredential.returnUrl } },
            } });
            expect(fresh.entry.replaces).toBeUndefined();
            expect((await priorFlow.start(signal)).status).toBe(403);
            await signIn('allowed-under-updated-rules', rotated, 'member@example.test', 'allowed', ['engineering', 'operations']);
            await signIn('denied-under-updated-rules', rotated, 'member@example.test', 'denied');

            const admin = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: admin.id, role: 'admin' } });
            const adminToken = await createAccountTokenForTests(admin.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
            await connection.dispose();
            connection = undefined;
            await homes.addHome({ name: 'Cloud Home', serverUrl: homeOrigin, serverIdentityId: homeId,
                accountId: admin.id, credentials: { token: adminToken }, accountEncryptionMode: 'plain' });
            connection = await connect(admin.id, { token: adminToken });
            const adminClient = createManagedIdentityProviderClient({ serverId: connection.serverId, accountId: admin.id });
            const secondPriorFlow = await getFlow();
            const adminSecret = 'issuer-fixture-second-administrator';
            const adminRules = { ...updated.value.config, allow: { ...signedAllow, groupsAny: ['security'] } };
            let providerAtWithdrawal: { revision: number } | null = null;
            refuseOldWithdrawal = async () => {
                providerAtWithdrawal = await db.identityProviderInstance.findUnique({ where: { id }, select: { revision: true } });
                return new Response(null, { status: 503 });
            };
            const adminSave = await adminClient.execute('identity.providers.update', {
                owner, id, expectedRevision: updated.value.revision, config: adminRules, clientSecret: adminSecret,
            }, { currentProvider: updated.value });
            expect(adminSave).toMatchObject({ kind: 'succeeded', value: { id, revision: updated.value.revision + 1,
                config: { allow: { groupsAny: ['security'] } }, previousCredentialWithdrawal: 'unconfirmed',
                brokerCredential: { owner, returnUrl: brokerCredential.returnUrl },
            } });
            if (adminSave.kind !== 'succeeded' || !adminSave.value.brokerCredential) throw new Error('Expected the second administrator’s private reference');
            expect(adminSave.value.brokerCredential.entryDigest).not.toBe(updated.value.brokerCredential.entryDigest);
            expect(providerAtWithdrawal).toEqual({ revision: adminSave.value.revision });
            expect((await secondPriorFlow.start(signal)).status).toBe(201);
            await signIn('allowed-after-warning', adminSecret, 'member@example.test', 'allowed', ['engineering', 'security']);
            await signIn('denied-after-warning', adminSecret, 'member@example.test', 'denied', ['engineering', 'operations']);

            const changedIssuer = await adminClient.execute('identity.providers.update', {
                owner, id, expectedRevision: adminSave.value.revision,
                config: { ...adminRules, issuer: 'https://other.example/realm' }, clientSecret: adminSecret,
            }, { currentProvider: adminSave.value });
            expect(changedIssuer).toMatchObject({ kind: 'failed', failure: { code: 'identity_provider_issuer_immutable' } });
            await expect(db.accountIdentity.findUniqueOrThrow({ where: { id: identity.id } })).resolves.toMatchObject({
                id: identity.id, accountId: member.id, provider: id, providerUserId: 'oidc-user', providerLogin: 'member',
            });
            await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
                encryptedSecrets: null, config: { brokerCredential: adminSave.value.brokerCredential },
            });
            await expect(db.teamIdentityConnection.findUniqueOrThrow({ where: { id: teamConnection.value.connection.id } })).resolves.toMatchObject({
                revision: teamConnection.value.connection.revision, settings: teamConnection.value.connection.settings,
            });
            const captured = messages.join('');
            expect(captured).not.toContain(secret);
            expect(captured).not.toContain(rotated);
            expect(captured).not.toContain(adminSecret);
            return;
        }

        const rotate = (by: typeof client, current: typeof saved.value, clientSecret: string) =>
            by.execute(MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1, {
                id, owner, expectedRevision: current.revision, clientSecret,
            }, { currentProvider: current });
        const admin = await db.account.create({ data: { encryptionMode: 'plain' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: admin.id, role: 'admin' } });
        await db.teamMembership.updateMany({ where: { teamId: team.id, accountId }, data: { role: 'member' } });
        await db.account.update({ where: { id: accountId }, data: { homeRole: 'member' } });
        const denied = await rotate(client, saved.value, rotated);
        expect(denied).toMatchObject({ kind: 'failed' });
        await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
            revision: saved.value.revision, config: { brokerCredential },
        });

        const adminToken = await createAccountTokenForTests(admin.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        await connection.dispose();
        connection = undefined;
        await homes.addHome({ name: 'Cloud Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId: admin.id, credentials: { token: adminToken }, accountEncryptionMode: 'plain' });
        connection = await connect(admin.id, { token: adminToken });
        const adminClient = createManagedIdentityProviderClient({ serverId: connection.serverId, accountId: admin.id });
        await homes.setActionPolicy(connection.serverId,
            [MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1, MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1,
                MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1], 'ui', 'allowed');
        const originalFlow = await getFlow();
        const replacement = await rotate(adminClient, saved.value, rotated);
        expect(replacement.kind, JSON.stringify(replacement)).toBe('succeeded');
        if (replacement.kind !== 'succeeded' || !replacement.value.brokerCredential) throw new Error('Expected the replacement');
        expect(replacement.value.revision).toBe(saved.value.revision + 1);
        expect(replacement.value.brokerCredential.entryDigest).not.toBe(brokerCredential.entryDigest);
        const fresh = BrokerScopedEntrySubmissionV1Schema.parse(enrolledEntries.at(-1));
        expect(fresh.entry.ownerSigningPublicKey).not.toBe(signedEntry.entry.ownerSigningPublicKey);
        expect(fresh.entry.replaces).toBeUndefined();
        expect((await originalFlow.start(signal)).status).toBe(403);
        await signIn('second-code', rotated);
        expect(exchanges).toEqual(['outside-team-domain', 'first-code', 'second-code']);
        expect(messages.join('')).not.toContain(secret);
        expect(messages.join('')).not.toContain(rotated);

        const direct = await home.inject({ method: 'POST', url: '/v1/identity/providers/create',
            headers: { authorization: 'Bearer ' + adminToken }, payload: { owner, config, displayName: 'Readable', clientSecret: secret } });
        expect(direct.statusCode).toBe(503);
        // The withdrawal scenario starts only after the Team has detached the connection.
        await db.teamIdentityConnection.delete({ where: { id: teamConnection.value.connection.id } });
        loseSecretSaveReply = true;
        await expect(rotate(adminClient, replacement.value, rotated)).resolves.toMatchObject({ kind: 'failed' });
        const listed = await adminClient.execute('identity.providers.list', { owner });
        const current = listed.kind === 'succeeded' && listed.value.items.find(item => item.id === id);
        if (!current || current.kind !== 'oidc') throw new Error('Expected the saved provider after reopening');
        expect(current.revision).toBe(replacement.value.revision + 1);
        expect(current.brokerCredential?.entryDigest).not.toBe(replacement.value.brokerCredential.entryDigest);
        const retried = await rotate(adminClient, current, rotated);
        expect(retried).toMatchObject({ kind: 'succeeded', value: { revision: current.revision + 1 } });
        if (retried.kind !== 'succeeded') throw new Error('Expected a new provider credential after retry');
        expect(retried.value.brokerCredential?.entryDigest).not.toBe(current.brokerCredential?.entryDigest);
        await signIn('after-lost-save-reply', rotated);
        const flow = await getFlow();
        const removal = { id, owner, expectedRevision: retried.value.revision };
        const sibling = await adminClient.execute(MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1, {
            owner, displayName: 'Another Team provider', config, clientSecret: secret,
        });
        if (sibling.kind !== 'succeeded' || !sibling.value.brokerCredential) throw new Error('Expected the sibling provider');
        const siblingInput = { owner, id: sibling.value.id, expectedRevision: sibling.value.revision };
        const updateSibling = (changes: { displayName: string } | { config: typeof config }, expectedRevision = sibling.value.revision) =>
            home.inject({ method: 'POST', url: '/v1/identity/providers/update', headers: { authorization: 'Bearer ' + adminToken },
                payload: { ...siblingInput, expectedRevision, ...changes } });

        const withdrawalStarted = Promise.withResolvers<void>();
        const finishWithdrawal = Promise.withResolvers<void>();
        pendingWithdrawal = { entered: withdrawalStarted.resolve, delivery: finishWithdrawal.promise };
        const waitingRemoval = adminClient.execute(MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1, removal);
        let changed: Awaited<ReturnType<typeof updateSibling>> | undefined;
        let updating: ReturnType<typeof updateSibling> | undefined;
        try {
            await Promise.race([withdrawalStarted.promise, waitingRemoval.then(() => {
                throw new Error('The App removal finished before starting the private withdrawal');
            })]);
            updating = updateSibling({ displayName: 'Renamed Team provider' });
            // Bound the test observation while the simulated network remains paused.
            void updating.then(result => { changed = result; });
            await vi.waitFor(() => expect(changed?.statusCode, changed?.body).toBe(200), { timeout: 5000 });
        } finally {
            finishWithdrawal.resolve();
            await Promise.allSettled([waitingRemoval, ...(updating ? [updating] : [])]);
        }
        expect(await waitingRemoval).toMatchObject({ kind: 'failed', failure: { code: 'broker_operation_unavailable' } });
        await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ revision: removal.expectedRevision });
        await signIn('after-refused-withdrawal', rotated);

        loseWithdrawalReply = true;
        const interrupted = await adminClient.execute(MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1, removal);
        expect(interrupted).toMatchObject({ kind: 'failed', failure: { code: 'broker_operation_unavailable' } });
        await expect(db.identityProviderInstance.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({ revision: removal.expectedRevision });
        expect((await flow.start(signal)).status).toBe(403);
        const removed = await adminClient.execute(MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1, removal);
        expect(removed).toMatchObject({ kind: 'succeeded' });

        const siblingRevision = sibling.value.revision + 1;
        const changedRules = await updateSibling({ config: { ...config, allow: { ...config.allow, groupsAny: ['Support'] } } }, siblingRevision);
        expect(changedRules.statusCode, changedRules.body).toBe(409);
        expect(changedRules.json()).toMatchObject({ error: 'identity_provider_credential_required' });

        const tampered = { ...sibling.value, revision: siblingRevision, brokerCredential: {
            ...sibling.value.brokerCredential, returnUrl: homeOrigin + '/v1/oauth/' + id + '/callback',
        } };
        const forbiddenRotation = await adminClient.execute(MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1, {
            ...siblingInput, expectedRevision: siblingRevision, clientSecret: rotated,
        }, { currentProvider: tampered });
        expect(forbiddenRotation).toMatchObject({ kind: 'failed', failure: { code: 'broker_signer_unavailable' } });
    } finally {
        await connection?.dispose();
        vi.restoreAllMocks();
        await homes.reset();
        await home.close();
        await broker?.close();
        await brokerStorage?.close();
        await harness.close();
    }
}, 120_000);
