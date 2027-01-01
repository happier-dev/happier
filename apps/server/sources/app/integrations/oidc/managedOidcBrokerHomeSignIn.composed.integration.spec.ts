import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import { BROKER_ENTRIES_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, computeBrokerEntryDigestV1, computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1, createBrokerPermissionSigningInputV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    ExternalOAuthFinalizeAuthSuccessResponseSchema,
    ExternalOAuthFinalizeConnectSuccessResponseSchema,
    ExternalOAuthParamsResponseSchema,
} from '@happier-dev/protocol/auth/externalOAuth';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { resolveBrokerOAuthCallbackV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { resolveHomeOAuthCallbackUrlV1 } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { OIDC_BROKER_ACTIONS, OIDC_BROKER_PLUGIN_ID, OIDC_BROKER_SECRET_MODE, OIDC_BROKER_SERVICE_ID, projectOidcBrokerSignInBinding } from '@happier-dev/protocol/identity/oidcBrokerV1';
import { ManagedOidcProviderConfigV1Schema } from '@happier-dev/protocol/identity/providers';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { registerAuthEntryRoute } from '@/app/api/routes/auth/registerAuthEntryRoute';
import { connectRoutes } from '@/app/api/routes/connect/connectRoutes';
import { auth } from '@/app/auth/auth';
import { registerTeamIdentityRoutes } from '@/app/teams/identity/registerTeamIdentityRoutes';
import { homeGovernanceRoutes } from '@/app/api/routes/home/homeGovernanceRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readIdentityProviderInstanceInTx } from '@/app/auth/providers/managed/identityProviderInstanceLifecycle';
import { readIdentityConnectionAdministrationSnapshotInTx } from '@/app/auth/providers/identityProviderCatalog';
import { submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { BrokerSignInStartedV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { sealBrokerEntrySecret } from '@/app/deployments/privateBroker/privateBrokerEntrySecret';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';


it('signs a Cloud Team member through Home and preserves complete and incomplete group evidence', async () => {
    const homeOrigin = 'https://api.happier.dev';
    const appOrigin = 'https://app.example';
    const brokerOrigin = 'https://private.example';
    const issuer = 'https://id.example/realm';
    const secret = 'issuer-fixture-original';
    const groupClaims = { groups: ['engineering'] };
    const submitToken = randomBytes(32).toString('base64url');
    const config = ManagedOidcProviderConfigV1Schema.parse({
        v: 1, kind: 'oidc', issuer, clientId: 'team-login', clientAuthenticationMethod: 'client_secret_post',
        scopes: 'openid profile email', httpTimeoutSeconds: 30,
        claims: { login: 'preferred_username', email: 'email', groups: 'groups' },
        allow: { usersAllowlist: ['member'], emailDomains: [], groupsAny: [], groupsAll: [] },
        fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null },
    });
    const harness = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, initFiles: true,
        tempDirPrefix: 'broker-oidc-app-', env: {
            HAPPIER_CANONICAL_SERVER_URL: homeOrigin, HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
            HAPPIER_WEBAPP_URL: appOrigin, HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        },
    });
    const home = createAuthenticatedTestApp({ authentication: 'real' });
    connectRoutes(home);
    registerTeamIdentityRoutes(home);
    registerAuthEntryRoute(home, { isEmailDeliveryReady: () => false });
    homeGovernanceRoutes(home);
    registerHomeBrokerRoutes(home);
    let brokerStorage: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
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

        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const keyId = 'oidc-test-key';
        const pin = { v: 1 as const, homeOrigin, homeId, brokerId: 'oidc-app-broker', proofLifetimeMs: 55_000,
            wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
            callbackUrl: brokerOrigin + '/v1/broker/oauth/callback',
            appCallbackUrl: appOrigin + '/oauth/connected-account/callback',
        };
        brokerStorage = await createBrokerTestDatabase();
        const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const jwk = { ...key.publicKey.export({ format: 'jwk' }), kid: 'test-issuer', alg: 'RS256', use: 'sig' };
        const exchanges: string[] = [];
        const codes = new Map<string, {
            nonce: string; challenge: string; secret: string; claims: Record<string, unknown>;
        }>();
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
                    preferred_username: 'member', email: 'member@example.test', email_verified: true, ...expected.claims,
                })).toString('base64url');
                const tokenData = header + '.' + body;
                const idToken = tokenData + '.' + sign('sha256', Buffer.from(tokenData), key.privateKey).toString('base64url');
                return Response.json({ token_type: 'Bearer', access_token: 'issuer-access-token', id_token: idToken });
            },
        });
        function authorizeAtIssuer(url: URL, code: string, claims: Record<string, unknown>): Response {
            const nonce = url.searchParams.get('nonce')!;
            const challenge = url.searchParams.get('code_challenge')!;
            const state = url.searchParams.get('state')!;
            const redirect = new URL(url.searchParams.get('redirect_uri')!);
            codes.set(code, { nonce, challenge, secret, claims });
            redirect.search = new URLSearchParams({ code, state, iss: issuer }).toString();
            return Response.redirect(redirect, 302);
        }

        const privateApp = broker.app;
        let brokerReachable = true;
        let brokerAnswerLost = false;
        let omitBrokerGroupEvidence = false;
        let emptyBrokerGroupEvidence = false;
        let brokerReads = 0;
        const fetchOutside = globalThis.fetch.bind(globalThis);
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== brokerOrigin) return fetchOutside(input, init);
            if (!brokerReachable) throw Object.assign(new Error('Broker fixture disconnected'), { code: 'ECONNREFUSED' });
            const requestBody = JSON.parse(String(init?.body));
            if (brokerAnswerLost && url.pathname === BROKER_ENTRIES_PATH_V1 && requestBody.kind === 'signIn.start') {
                return Response.json({ ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain' }, {
                    status: 503, headers: { 'cache-control': 'no-store' },
                });
            }
            const answer = await privateApp.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            if (url.pathname === BROKER_ENTRIES_PATH_V1 && requestBody.kind === 'signIn.read') {
                brokerReads++;
                if ((omitBrokerGroupEvidence || emptyBrokerGroupEvidence) && answer.statusCode === 200) {
                    const previousWireAnswer = answer.json();
                    if (omitBrokerGroupEvidence) {
                        delete previousWireAnswer.identity.groups;
                        delete previousWireAnswer.identity.groupsIncomplete;
                    } else {
                        previousWireAnswer.identity.groups = null;
                        previousWireAnswer.identity.groupsIncomplete = false;
                    }
                    return Response.json(previousWireAnswer, { headers: { 'cache-control': 'no-store' } });
                }
            }
            return new Response(answer.body, { status: answer.statusCode,
                headers: { 'cache-control': String(answer.headers['cache-control'] ?? '') } });
        });

        const id = randomUUID();
        const signingSeed = randomBytes(32);
        const ownerSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const brokerCredentialCallbackUrl = resolveBrokerOAuthCallbackV1(pin.callbackUrl, config.issuer)?.href;
        if (!brokerCredentialCallbackUrl) throw new Error('Expected the Broker callback URL');
        const brokerCredentialReturnUrl = resolveHomeOAuthCallbackUrlV1(homeOrigin, id);
        const entryHeader = {
            v: 1 as const, homeId, brokerId: pin.brokerId, owner, entryId: randomUUID(), entryVersion: 1,
            ref: { service: { pluginId: OIDC_BROKER_PLUGIN_ID, localId: OIDC_BROKER_SERVICE_ID }, accountId: id },
            authenticationModeId: OIDC_BROKER_SECRET_MODE, ownerSigningPublicKey, destination: config.issuer,
            settings: { signIn: { [OIDC_BROKER_ACTIONS.signIn]: { binding: projectOidcBrokerSignInBinding(config), returnUrl: brokerCredentialReturnUrl } } },
        };
        const sealedSecret = await sealBrokerEntrySecret(
            { keyId, publicKey, privateKey }, createBrokerEntrySealContextV1(entryHeader, keyId),
            { credentialValues: { clientSecret: secret }, configurationValues: {} },
        );
        const entry = { ...entryHeader, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
        const entrySignature = encodeBase64(await signAccountMlDsa65(createBrokerEntrySigningInputV1(entry), signingSeed, randomBytes), 'base64url');
        const enrolled = await home.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
            headers: { authorization: 'Bearer ' + token }, payload: { entry, sealedSecret, signature: entrySignature } });
        expect(enrolled.statusCode, enrolled.body).toBe(201);
        const enrolledEntryDigest = enrolled.json().entryDigest as string;
        const permissionBody = {
            v: 1 as const, homeId, brokerId: pin.brokerId, owner, permissionId: randomUUID(), entryDigest: enrolledEntryDigest,
            signingPublicKey: ownerSigningPublicKey, actions: [OIDC_BROKER_ACTIONS.signIn],
        };
        const permissionSignature = encodeBase64(await signAccountMlDsa65(createBrokerPermissionSigningInputV1(permissionBody), signingSeed, randomBytes), 'base64url');
        const granted = await home.inject({ method: 'POST', url: HOME_BROKER_PERMISSIONS_PATH_V1,
            headers: { authorization: 'Bearer ' + token }, payload: { scopedPermission: permissionBody, signature: permissionSignature } });
        expect(granted.statusCode, granted.body).toBe(201);
        const grantedPermission = granted.json();
        const brokerCredential = { v: 1 as const, homeId, brokerId: pin.brokerId, owner,
            entryDigest: enrolledEntryDigest, permission: { permissionId: grantedPermission.permissionId, permissionDigest: grantedPermission.permissionDigest },
            callbackUrl: brokerCredentialCallbackUrl, returnUrl: brokerCredentialReturnUrl };
        const savedResponse = await home.inject({ method: 'POST', url: '/v1/identity/providers/create',
            headers: { authorization: 'Bearer ' + token },
            payload: { id, owner, displayName: 'Team sign-in', config, brokerCredential },
        });
        expect(savedResponse.statusCode, savedResponse.body).toBe(200);
        const savedValue = savedResponse.json() as { id: string; revision: number; securityRevision: number; brokerCredential?: typeof brokerCredential; secret: { configured: boolean; health?: string } };
        if (!savedValue.brokerCredential) throw new Error('Expected the saved private reference');
        const { resolveManagedOidcBrokerSignIn } = await import('@/app/auth/providers/managed/managedOidcBrokerHome');
        const getFlow = async () => {
            const resolved = await inReadSnapshot(tx => readIdentityProviderInstanceInTx(tx, { id, owner }));
            if (resolved.status !== 'ready') throw new Error('Expected stored Team provider');
            const flow = resolveManagedOidcBrokerSignIn(resolved.instance, homeOrigin);
            if (!flow) throw new Error('Expected the stored browser exchange');
            return flow;
        };
        const signal = new AbortController().signal;
        const { v, brokerId, entryDigest: credentialEntryDigest, permission: credentialPermission } = brokerCredential;
        const crossTeam = await submitPrivateBrokerRequestWithStatus(BROKER_ENTRIES_PATH_V1, {
            v, brokerId, homeId, entryDigest: credentialEntryDigest, permission: credentialPermission, actionId: OIDC_BROKER_ACTIONS.signIn,
            kind: 'signIn.start', owner: { kind: 'team', teamId: other.id }, binding: projectOidcBrokerSignInBinding(config),
        }, BrokerSignInStartedV1Schema, signal);
        expect(crossTeam.status).toBe(403);
        async function signIn(code: string, password: string) {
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
            codes.set(code, { nonce, challenge, secret: password, claims: groupClaims });
            const callback = await privateApp.inject({
                method: 'GET', url: new URL(redirect).pathname + '?' + new URLSearchParams({ code, state, iss: issuer }),
            });
            expect(callback.headers.location).toBe(flow.returnUrl + '?attemptDigest=' + started.body.attemptDigest);
            const result = await flow.read(started.body, signal);
            expect(result.body).toMatchObject({ ok: true, membership: 'allowed', identity: { issuer, subject: 'oidc-user', login: 'member' } });
            expect(JSON.stringify(result.body)).not.toContain('issuer-access-token');
        }
        await signIn('first-code', secret);
        const member = await db.account.create({ data: { encryptionMode: 'plain', username: 'team-member' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: 'member' } });
        const memberToken = await createAccountTokenForTests(member.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        await db.accountIdentity.create({ data: { accountId: member.id, provider: id, providerUserId: 'oidc-user' } });
        const connectionSettings = { v: 1, kind: 'oidc', allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] };
        await db.identityProviderInstance.update({
            where: { id }, data: { enabled: true, firstEnabledAt: new Date() },
        });
        const teamConnection = await db.teamIdentityConnection.create({ data: {
            teamId: team.id, providerInstanceId: id, enabled: true, firstEnabledAt: new Date(),
            externalReference: { v: 1, kind: 'oidc' },
            settings: connectionSettings,
        } });

        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Engineers' } });
        const groupBinding = await db.teamExternalGroupBinding.create({ data: {
            teamId: team.id, teamGroupId: group.id, teamIdentityConnectionId: teamConnection.id,
            externalGroupId: 'engineering', bindingMode: 'native_target',
        } });
        const groupContributionCount = () => db.teamGroupMembershipExternalContribution.count({
            where: { teamMembershipId: membership.id, externalGroupBindingId: groupBinding.id },
        });

        const memberHeaders = { authorization: 'Bearer ' + memberToken };
        const teamQuery = new URLSearchParams({
            purpose: 'team_admission', origin: 'team', teamId: team.id, connectionId: teamConnection.id,
        });
        async function reachHomeCallback(startUrl: string, code: string, claims: Record<string, unknown>) {
            const launchUrl = new URL(startUrl);
            expect(launchUrl.origin).toBe(homeOrigin);
            const launch = await home.inject(launchUrl.pathname + launchUrl.search);
            expect(launch.statusCode).toBe(303);
            const setCookie = launch.headers['set-cookie'];
            const cookie = (typeof setCookie === 'string' ? setCookie : setCookie?.[0])?.split(';', 1)[0];
            if (!cookie || typeof launch.headers.location !== 'string') throw new Error('Expected browser launch');
            const authorization = new URL(launch.headers.location);
            expect(authorization.origin + authorization.pathname).toBe('https://id.example/authorize');
            const issuerReply = authorizeAtIssuer(authorization, code, claims);
            const privateCallback = new URL(issuerReply.headers.get('location')!);
            expect(privateCallback.origin).toBe(brokerOrigin);
            const brokerReply = await privateApp.inject(privateCallback.pathname + privateCallback.search);
            expect(brokerReply.statusCode).toBe(303);
            const homeCallback = new URL(String(brokerReply.headers.location));
            expect(homeCallback.origin).toBe(homeOrigin);
            return { url: homeCallback.pathname + homeCallback.search, cookie };
        }

        async function finishHomeCallback(callback: Readonly<{ url: string; cookie: string }>) {
            const result = await home.inject({ method: 'GET', url: callback.url, headers: { cookie: callback.cookie } });
            expect(result.statusCode).toBe(302);
            const returnUrl = new URL(String(result.headers.location));
            expect(returnUrl.origin).toBe(appOrigin);
            return returnUrl;
        }

        const throughIssuer = async (startUrl: string, code: string, claims: Record<string, unknown>) =>
            finishHomeCallback(await reachHomeCallback(startUrl, code, claims));

        const params = await home.inject({
            method: 'GET', url: `/v1/connect/external/${id}/params?${teamQuery}`, headers: memberHeaders,
        });
        expect(params.statusCode, params.statusCode === 200 ? undefined : params.json().error).toBe(200);
        const started = ExternalOAuthParamsResponseSchema.parse(params.json());
        expect(started).toMatchObject({ purpose: 'team_admission', teamId: team.id });
        const readsBeforeCompletion = brokerReads;
        const returnUrl = await throughIssuer(started.url, 'home-code', groupClaims);
        expect(brokerReads).toBe(readsBeforeCompletion + 1);
        expect(returnUrl.searchParams.get('error')).toBeNull();
        const pending = returnUrl.searchParams.get('pending');
        if (!pending) throw new Error('Expected the Home sign-in continuation');
        const finalized = await home.inject({
            method: 'POST', url: `/v1/connect/external/${id}/finalize`, headers: memberHeaders,
            payload: { pending, username: 'team-member' },
        });
        expect(finalized.statusCode, finalized.statusCode === 200 ? undefined : finalized.json().error).toBe(200);
        const signInResult = ExternalOAuthFinalizeConnectSuccessResponseSchema.parse(finalized.json());
        if (!signInResult.token) throw new Error('Expected the signed-in member credential');
        expect(await auth.verifyToken(signInResult.token)).toMatchObject({
            userId: member.id, authority: 'present_user', authenticationEvidence: expect.arrayContaining([
                expect.objectContaining({ kind: 'provider', providerId: id, teamConnectionId: teamConnection.id }),
            ]),
        });
        await expect(db.teamMembership.findUnique({ where: { id: membership.id } })).resolves.toMatchObject({ status: 'active' });

        async function startKeylessSignIn(teamId = team.id) {
            const proof = randomBytes(32).toString('base64url');
            const query = new URLSearchParams(teamQuery);
            query.set('teamId', teamId);
            query.set('mode', 'keyless');
            query.set('proofHash', createHash('sha256').update(proof).digest('hex'));
            const response = await home.inject(`/v1/auth/external/${id}/params?${query}`);
            return { response, proof };
        }

        async function beginKeylessBrowserSignIn(code: string, claims: Record<string, unknown>) {
            const { response, proof } = await startKeylessSignIn();
            expect(response.statusCode, response.statusCode === 200 ? undefined : response.json().error).toBe(200);
            const entry = ExternalOAuthParamsResponseSchema.parse(response.json());
            return { callback: await reachHomeCallback(entry.url, code, claims), proof };
        }

        function pendingFrom(returnToApp: URL) {
            expect(returnToApp.searchParams.get('error')).toBeNull();
            const pending = returnToApp.searchParams.get('pending');
            if (!pending) throw new Error('Expected the Home keyless sign-in continuation');
            return pending;
        }

        function finalizeKeylessSignIn(pending: string, proof: string) {
            return home.inject({
                method: 'POST', url: `/v1/auth/external/${id}/finalize-keyless`, payload: { pending, proof },
            });
        }

        async function finishKeylessSignIn(code: string, claims: Record<string, unknown>) {
            const { callback, proof } = await beginKeylessBrowserSignIn(code, claims);
            const finalized = await finalizeKeylessSignIn(pendingFrom(await finishHomeCallback(callback)), proof);
            expect(finalized.statusCode, finalized.statusCode === 200 ? undefined : finalized.json().error).toBe(200);
            const signedIn = ExternalOAuthFinalizeAuthSuccessResponseSchema.parse(finalized.json());
            expect(await auth.verifyToken(signedIn.token)).toMatchObject({
                userId: member.id, authority: 'present_user', authenticationEvidence: expect.arrayContaining([
                    expect.objectContaining({ kind: 'provider', providerId: id, teamConnectionId: teamConnection.id }),
                ]),
            });
        }

        // Start from a previously mapped group, then exercise the older response
        // shape at the transport boundary after the real Broker exchange.
        await db.teamGroupMembership.upsert({
            where: { teamGroupId_teamMembershipId: { teamGroupId: group.id, teamMembershipId: membership.id } },
            create: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id },
            update: {},
        });
        await db.teamGroupMembershipExternalContribution.upsert({
            where: { teamGroupId_teamMembershipId_externalGroupBindingId: {
                teamGroupId: group.id, teamMembershipId: membership.id, externalGroupBindingId: groupBinding.id,
            } },
            create: { teamGroupId: group.id, teamMembershipId: membership.id, externalGroupBindingId: groupBinding.id },
            update: {},
        });
        omitBrokerGroupEvidence = true;
        try {
            await finishKeylessSignIn('missing-broker-groups', { groups: [] });
            await expect(groupContributionCount()).resolves.toBe(1);
        } finally {
            omitBrokerGroupEvidence = false;
        }
        await finishKeylessSignIn('incomplete-groups', { _claim_names: { groups: 'directory' } });
        await expect(groupContributionCount()).resolves.toBe(1);
        await finishKeylessSignIn('empty-groups', { groups: [] });
        await expect(groupContributionCount()).resolves.toBe(0);
        await finishKeylessSignIn('mapped-groups', groupClaims);
        await expect(groupContributionCount()).resolves.toBe(1);
        emptyBrokerGroupEvidence = true;
        try {
            await finishKeylessSignIn('no-company-groups', groupClaims);
            await expect(groupContributionCount()).resolves.toBe(0);
        } finally {
            emptyBrokerGroupEvidence = false;
        }

        await finishKeylessSignIn('mapped-groups-after-empty', groupClaims);
        await expect(groupContributionCount()).resolves.toBe(1);

        const adminHeaders = { authorization: 'Bearer ' + token };
        const homeTestPayload = {
            owner, id, expectedRevision: savedValue.revision, expectedSecurityRevision: savedValue.securityRevision,
        };
        delete process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN;
        try {
            const homeMissingBroker = await home.inject({
                method: 'POST', url: '/v1/identity/providers/test/start', headers: adminHeaders, payload: homeTestPayload,
            });
            expect(homeMissingBroker.statusCode).toBe(503);
            expect(homeMissingBroker.json()).toMatchObject({ error: 'broker_not_configured' });
            const teamMissingBroker = await home.inject({
                method: 'POST', url: '/v1/teams/identity/connections/test/start', headers: adminHeaders,
                payload: { v: 1, teamId: team.id, connectionId: teamConnection.id, expectedRevision: teamConnection.revision },
            });
            expect(teamMissingBroker.statusCode).toBe(503);
            expect(teamMissingBroker.json()).toMatchObject({ error: 'broker_not_configured' });
        } finally {
            process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = brokerOrigin;
        }
        brokerAnswerLost = true;
        try {
            const homeLostBroker = await home.inject({
                method: 'POST', url: '/v1/identity/providers/test/start', headers: adminHeaders, payload: homeTestPayload,
            });
            expect(homeLostBroker.statusCode).toBe(503);
            expect(homeLostBroker.json()).toMatchObject({ error: 'broker_operation_outcome_uncertain' });
            const teamLostBroker = await home.inject({
                method: 'POST', url: '/v1/teams/identity/connections/test/start', headers: adminHeaders,
                payload: { v: 1, teamId: team.id, connectionId: teamConnection.id, expectedRevision: teamConnection.revision },
            });
            expect(teamLostBroker.statusCode).toBe(503);
            expect(teamLostBroker.json()).toMatchObject({ error: 'broker_operation_outcome_uncertain' });
        } finally {
            brokerAnswerLost = false;
        }
        const testStart = await home.inject({
            method: 'POST', url: '/v1/teams/identity/connections/test/start', headers: adminHeaders,
            payload: { v: 1, teamId: team.id, connectionId: teamConnection.id, expectedRevision: teamConnection.revision },
        });
        expect(testStart.statusCode, testStart.statusCode === 200 ? undefined : testStart.json().error).toBe(200);
        const diagnosticReturn = await throughIssuer(testStart.json().authorizeUrl, 'admin-test-denied', {
            preferred_username: 'contractor', ...groupClaims,
        });
        expect(diagnosticReturn.searchParams.get('error')).toBeNull();
        const resultHandle = diagnosticReturn.searchParams.get('resultHandle');
        expect(resultHandle).toBeTruthy();
        expect(diagnosticReturn.searchParams.get('pending')).toBeNull();
        const consumedTest = await home.inject({
            method: 'POST', url: '/v1/teams/identity/connections/test/consume', headers: adminHeaders,
            payload: { v: 1, teamId: team.id, connectionId: teamConnection.id, resultHandle },
        });
        expect(consumedTest.statusCode, consumedTest.statusCode === 200 ? undefined : consumedTest.json().error).toBe(200);
        expect(consumedTest.json().diagnostics).toMatchObject({
            eligibility: { status: 'ineligible' },
            groups: { state: 'complete', count: 1 },
        });
        await expect(groupContributionCount()).resolves.toBe(1);

        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [
                { kind: 'team_connection', connectionId: teamConnection.id },
                { kind: 'home_method', methodId: 'email_password' },
            ],
        } } });
        const administrationSnapshot = await inReadSnapshot(tx => readIdentityConnectionAdministrationSnapshotInTx(tx, {
            env: process.env, teamId: team.id,
        }));
        const runtimeFingerprint = administrationSnapshot.runtimeCurrentness.get(id)?.runtimeFingerprint;
        if (!runtimeFingerprint) throw new Error('Expected the current provider runtime fingerprint');
        const administratorIdentity = await db.accountIdentity.findFirst({ where: { accountId, provider: id } })
            ?? await db.accountIdentity.create({ data: { accountId, provider: id, providerUserId: 'admin-oidc-user' } });
        const administratorToken = await auth.createToken(accountId, undefined, {
            kind: 'account', authority: 'present_user', signIn: 'new',
            authenticationEvidence: [{ kind: 'provider', providerId: id, identityId: administratorIdentity.id, runtimeFingerprint, teamConnectionId: teamConnection.id }],
        });
        const administratorHeaders = { authorization: 'Bearer ' + administratorToken };
        const { callback: waitingForHome } = await beginKeylessBrowserSignIn('outage-code', groupClaims);
        brokerReachable = false;
        try {
            const outage = await finishHomeCallback(waitingForHome);
            expect(outage.searchParams.get('error')).toBe('broker_operation_unavailable');
            expect(outage.searchParams.get('pending')).toBeNull();

            const fresh = await startKeylessSignIn();
            expect(fresh.response.statusCode).toBe(503);
            expect(fresh.response.json()).toMatchObject({ error: 'broker_operation_unavailable' });
            const fallback = await home.inject({
                method: 'POST', url: '/v1/auth/entry', payload: { v: 1, scope: { kind: 'team', teamId: team.id } },
            });
            expect(fallback.statusCode).toBe(200);
            expect(AuthEntryProjectionV1Schema.parse(fallback.json())).toMatchObject({
                state: 'admission_required',
                actions: expect.arrayContaining([expect.objectContaining({
                    kind: 'authenticate', methodId: 'email_password', action: 'login', origin: 'home',
                })]),
            });
        } finally {
            brokerReachable = true;
        }

        delete process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN;
        try {
            const missingBroker = await startKeylessSignIn();
            expect(missingBroker.response.statusCode).toBe(503);
            expect(missingBroker.response.json()).toMatchObject({ error: 'broker_not_configured' });
        } finally {
            process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = brokerOrigin;
        }

        const otherTeam = await startKeylessSignIn(other.id);
        expect(otherTeam.response.statusCode).toBe(404);
        expect(otherTeam.response.json()).toMatchObject({ error: 'unsupported-provider' });

        const outsider = await db.account.create({ data: { encryptionMode: 'plain', username: 'team-outsider' } });
        await db.accountIdentity.create({ data: { accountId: outsider.id, provider: id, providerUserId: 'outsider' } });
        const outsiderAttempt = await beginKeylessBrowserSignIn('outsider-code', {
            sub: 'outsider', email: 'outsider@example.test',
        });
        const memberAttempt = await beginKeylessBrowserSignIn('member-code', {});
        const readsBeforeWrongBrowser = brokerReads;
        const wrongBrowser = await finishHomeCallback({
            url: memberAttempt.callback.url, cookie: outsiderAttempt.callback.cookie,
        });
        expect(wrongBrowser.searchParams.get('error')).toBe('invalid_state');
        expect(wrongBrowser.searchParams.get('pending')).toBeNull();
        expect(brokerReads).toBe(readsBeforeWrongBrowser);

        const memberPending = pendingFrom(await finishHomeCallback(memberAttempt.callback));
        const memberConfirmed = await finalizeKeylessSignIn(memberPending, memberAttempt.proof);
        expect(memberConfirmed.statusCode).toBe(200);
        const memberSignedIn = ExternalOAuthFinalizeAuthSuccessResponseSchema.parse(memberConfirmed.json());
        expect(await auth.verifyToken(memberSignedIn.token)).toMatchObject({ userId: member.id });
        const readsBeforeReplay = brokerReads;
        const repeatedCallback = await finishHomeCallback(memberAttempt.callback);
        expect(brokerReads).toBe(readsBeforeReplay);
        expect(repeatedCallback.searchParams.get('error')).toBe('invalid_state');
        expect(repeatedCallback.searchParams.get('pending')).toBeNull();
        const repeatedFinalize = await finalizeKeylessSignIn(memberPending, memberAttempt.proof);
        expect(repeatedFinalize.statusCode).toBe(404);
        expect(repeatedFinalize.json()).toEqual({ error: 'unsupported-provider' });

        const outsiderDenied = await finalizeKeylessSignIn(
            pendingFrom(await finishHomeCallback(outsiderAttempt.callback)), outsiderAttempt.proof,
        );
        expect(outsiderDenied.statusCode).toBe(403);
        expect(outsiderDenied.json()).toEqual({ error: 'team_authentication_required' });
        await expect(db.teamMembership.count({ where: { teamId: team.id, accountId: outsider.id } })).resolves.toBe(0);

        const oldTokenEntryBefore = await home.inject({
            method: 'POST', url: '/v1/auth/entry', headers: { authorization: 'Bearer ' + signInResult.token },
            payload: { v: 1, scope: { kind: 'team', teamId: team.id } },
        });
        expect(oldTokenEntryBefore.statusCode).toBe(200);
        expect(oldTokenEntryBefore.json()).toMatchObject({ state: 'already_member' });

        const tightened = await home.inject({
            method: 'POST', url: '/v1/teams/identity/connections/settings/update', headers: administratorHeaders,
            payload: { v: 1, teamId: team.id, connectionId: teamConnection.id, expectedRevision: teamConnection.revision,
                settings: { ...connectionSettings, allowedUsers: ['contractor'] } },
        });
        expect(tightened.statusCode, tightened.statusCode === 200 ? undefined : tightened.json().error).toBe(200);
        const oldTokenEntry = await home.inject({
            method: 'POST', url: '/v1/auth/entry', headers: { authorization: 'Bearer ' + signInResult.token },
            payload: { v: 1, scope: { kind: 'team', teamId: team.id } },
        });
        expect(oldTokenEntry.statusCode).toBe(200);
        expect(oldTokenEntry.json()).toMatchObject({ state: 'admission_required' });
        const contractor = await beginKeylessBrowserSignIn('broker-denied', { preferred_username: 'contractor' });
        const brokerDenied = await finishHomeCallback(contractor.callback);
        expect(brokerDenied.searchParams.get('error')).toBe('not-eligible');
        expect(brokerDenied.searchParams.get('pending')).toBeNull();

        const allowedByBroker = await beginKeylessBrowserSignIn('connection-denied', groupClaims);
        const connectionDenied = await finalizeKeylessSignIn(
            pendingFrom(await finishHomeCallback(allowedByBroker.callback)), allowedByBroker.proof,
        );
        expect(connectionDenied.statusCode).toBe(403);
        expect(connectionDenied.json()).toEqual({ error: 'not-eligible' });

        expect(exchanges).toEqual([
            'first-code', 'home-code', 'missing-broker-groups', 'incomplete-groups', 'empty-groups', 'mapped-groups', 'no-company-groups', 'mapped-groups-after-empty', 'admin-test-denied', 'outage-code',
            'outsider-code', 'member-code', 'broker-denied', 'connection-denied',
        ]);

    } finally {
        vi.restoreAllMocks();
        await home.close();
        await broker?.close();
        await brokerStorage?.close();
        await harness.close();
    }
}, 120_000);
