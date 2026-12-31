import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign as signBytes } from 'node:crypto';
import { expect, it } from 'vitest';

import {
    BROKER_ENTRIES_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1,
    computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1,
    type BrokerScopedEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_OAUTH_CALLBACK_PATH_V1, BrokerSignInCompletedV1Schema, BrokerSignInStartedV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { BROKER_PERMISSIONS_PATH_V1, createBrokerPermissionSigningInputV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    OIDC_BROKER_ACTIONS, OIDC_BROKER_PLUGIN_ID, OIDC_BROKER_SECRET_MODE, OIDC_BROKER_SERVICE_ID,
    type OidcBrokerSignInBindingV1,
} from '@happier-dev/protocol/identity/oidcBrokerV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

it('exchanges a Team’s signed OpenID entry with its current sealed secret and returns only verified identity', async () => {
    const issuer = 'https://identity.example/realm';
    const authorizationEndpoint = 'https://identity.example/authorize';
    const tokenEndpoint = 'https://identity.example/token';
    const jwksUri = 'https://identity.example/jwks';
    const userInfoEndpoint = 'https://identity.example/userinfo';
    const brokerOrigin = 'https://broker.example';
    const callbackUrl = brokerOrigin + BROKER_OAUTH_CALLBACK_PATH_V1;
    const returnUrl = 'https://home.example/signin/return';
    const appCallbackUrl = 'https://app.example/oauth/connected-account/callback';
    const actionId = OIDC_BROKER_ACTIONS.signIn;
    const binding: OidcBrokerSignInBindingV1 = {
        issuer, clientId: 'team-client', clientAuthenticationMethod: 'client_secret_basic',
        scopes: 'openid profile email', httpTimeoutSeconds: 30,
        claims: { login: 'preferred_username', email: 'email', groups: 'roles' }, fetchUserInfo: true,
        allow: { usersAllowlist: [], emailDomains: [], groupsAny: ['engineering'], groupsAll: [] },
    };
    const scope = { v: 1 as const, homeId: 'home', brokerId: 'broker', owner: { kind: 'team' as const, teamId: 'team-a' } };
    const transportAuth = randomBytes(32).toString('base64url');
    const seed = randomBytes(32);
    const signature = async (value: Uint8Array) =>
        Buffer.from(await signAccountMlDsa65(value, seed, randomBytes)).toString('base64url');
    const ownerSigningPublicKey = Buffer.from(await deriveAccountMlDsa65PublicKey(seed)).toString('base64url');
    const wrapping = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'secret-key', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
    const signer = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const publicKey = { ...signer.publicKey.export({ format: 'jwk' }), kid: 'issuer-key', alg: 'RS256', use: 'sig' };
    const expected = new Map<string, { challenge: string; nonce: string; redirect: string; secret: string }>();
    const exchanges: string[] = [];
    let metadataRequests = 0;
    let advertisedTokenEndpoint = tokenEndpoint;
    let groupClaims: { roles?: readonly string[]; _claim_names?: { roles: string } } = {
        roles: [' Engineering ', 'engineering', 'Dev Rel', ''],
    };
    const database = await createBrokerTestDatabase();
    const broker = await createPrivateDeploymentBroker({ databaseUrl: database.url, brokerId: scope.brokerId, key,
        proofLifetimeMs: 55_000, submissionTokens: [{ homeId: scope.homeId, token: transportAuth }],
        oauthCallbackUrl: callbackUrl, oauthAppCallbackUrl: appCallbackUrl,
        resolveProviderAddresses: async hostname => hostname === 'private.example' ? ['10.0.0.1'] : ['1.1.1.1'],
        async fetchProvider(target, init) {
            const url = new URL(String(target)).href;
            if (url === issuer + '/.well-known/openid-configuration') {
                metadataRequests += 1;
                return Response.json({
                    issuer, authorization_endpoint: authorizationEndpoint, token_endpoint: advertisedTokenEndpoint,
                    jwks_uri: jwksUri, userinfo_endpoint: userInfoEndpoint,
                    response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
                    id_token_signing_alg_values_supported: ['RS256'], authorization_response_iss_parameter_supported: true,
                });
            }
            if (url === jwksUri) return Response.json({ keys: [publicKey] });
            if (url === userInfoEndpoint) {
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer issuer-access-token');
                return Response.json({ sub: 'upstream-subject', preferred_username: 'Alice', email: 'Alice@Example.com',
                    email_verified: true, ...groupClaims, privateClaim: 'raw evidence' });
            }
            expect(url).toBe(tokenEndpoint);
            const form = new URLSearchParams(await new Response(init?.body).text());
            const code = form.get('code')!;
            exchanges.push(code);
            const grant = expected.get(code);
            if (!grant) throw new Error('Unexpected authorization code');
            expect(init?.method).toBe('POST');
            const authorization = new Headers(init?.headers).get('authorization') ?? '';
            const [scheme, encoded] = authorization.split(' ');
            expect(scheme).toBe('Basic');
            const credentials = Buffer.from(encoded ?? '', 'base64').toString('utf8').split(':').map(decodeURIComponent);
            expect(credentials).toEqual([binding.clientId, grant.secret]);
            expect(form.get('redirect_uri')).toBe(grant.redirect);
            expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(grant.challenge);
            const now = Math.floor(Date.now() / 1000);
            const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: publicKey.kid })).toString('base64url');
            const claims = Buffer.from(JSON.stringify({
                iss: issuer, aud: binding.clientId, sub: 'upstream-subject', iat: now, exp: now + 60,
                nonce: code === 'bad-nonce' ? 'wrong-nonce' : grant.nonce,
            })).toString('base64url');
            const token = header + '.' + claims;
            const idToken = token + '.' + signBytes('sha256', Buffer.from(token), signer.privateKey).toString('base64url');
            return Response.json({ token_type: 'Bearer', access_token: 'issuer-access-token', refresh_token: 'issuer-refresh-token', id_token: idToken });
        } });

    try {
        const post = (url: string, payload: object) => broker.app.inject({
            method: 'POST', url, payload, headers: { authorization: 'Bearer ' + transportAuth },
        });
        async function enroll(clientSecret: string, replaces?: string): Promise<string> {
            const header = { ...scope, entryId: randomUUID(), entryVersion: replaces ? 2 : 1, authenticationModeId: OIDC_BROKER_SECRET_MODE,
                destination: issuer, ownerSigningPublicKey,
                ref: { service: { pluginId: OIDC_BROKER_PLUGIN_ID, localId: OIDC_BROKER_SERVICE_ID }, accountId: 'team-identity' },
                settings: { signIn: { [actionId]: { binding, returnUrl } } },
                ...(replaces ? { replaces } : {}),
            } satisfies BrokerScopedEntryHeaderV1;
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), {
                credentialValues: { clientSecret }, configurationValues: {},
            });
            const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const response = await post(BROKER_ENTRIES_PATH_V1, { entry, sealedSecret, signature: await signature(createBrokerEntrySigningInputV1(entry)) });
            expect(response.statusCode, response.body).toBe(201);
            return response.json().entryDigest;
        }
        async function permit(entryDigest: string) {
            const grant = { ...scope, entryDigest, signingPublicKey: ownerSigningPublicKey, permissionId: randomUUID(), actions: [actionId] };
            const permitted = await post(BROKER_PERMISSIONS_PATH_V1, {
                scopedPermission: grant, signature: await signature(createBrokerPermissionSigningInputV1(grant)),
            });
            expect(permitted.statusCode, permitted.body).toBe(201);
            const { permissionId, permissionDigest } = permitted.json();
            return { kind: 'signIn.start', ...scope, entryDigest, actionId, binding, permission: { permissionId, permissionDigest } };
        }
        async function finish(request: Awaited<ReturnType<typeof permit>>, code: string, secret: string, responseIssuer = issuer) {
            const response = await post(BROKER_ENTRIES_PATH_V1, request);
            expect(response.statusCode, response.body).toBe(201);
            const started = BrokerSignInStartedV1Schema.parse(response.json());
            const authorization = new URL(started.authorizationUrl);
            expect(authorization.origin + authorization.pathname).toBe(authorizationEndpoint);
            expect(authorization.searchParams.get('client_id')).toBe(binding.clientId);
            expect(authorization.searchParams.get('scope')).toBe(binding.scopes);
            expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
            const redirect = authorization.searchParams.get('redirect_uri')!;
            const nonce = authorization.searchParams.get('nonce')!;
            const challenge = authorization.searchParams.get('code_challenge')!;
            const state = authorization.searchParams.get('state')!;
            expect(nonce).toBeTruthy();
            expect(nonce).not.toBe(state);
            expect(challenge).toBeTruthy();
            expected.set(code, { redirect, nonce, challenge, secret });
            const callback = await broker.app.inject({
                method: 'GET', url: new URL(redirect).pathname + '?' + new URLSearchParams({ code, state, iss: responseIssuer }),
            });
            expect(callback.headers.location).toBe(returnUrl + '?attemptDigest=' + started.attemptDigest);
            return post(BROKER_ENTRIES_PATH_V1, { kind: 'signIn.read', v: 1, homeId: scope.homeId, brokerId: scope.brokerId,
                attemptDigest: started.attemptDigest, returnValue: started.returnValue });
        }
        const original = await permit(await enroll('first-secret'));
        for (const mismatch of [
            { ...original, owner: { kind: 'team', teamId: 'team-b' } },
            { ...original, binding: { ...binding, issuer: 'https://other.example/realm' } },
            { ...original, binding: { ...binding, clientId: 'other-client' } },
            { ...original, binding: { ...binding, allow: { ...binding.allow, groupsAny: [] } } },
        ]) {
            const refused = await post(BROKER_ENTRIES_PATH_V1, mismatch);
            expect(refused.statusCode, refused.body).toBe(403);
        }
        expect(metadataRequests).toBe(0);
        const first = await finish(original, 'first-code', 'first-secret');
        expect(first.statusCode, first.body).toBe(200);
        expect(BrokerSignInCompletedV1Schema.parse(first.json())).toEqual({
            ok: true, membership: 'allowed', identity: { issuer, subject: 'upstream-subject',
                login: 'alice', email: 'alice@example.com', emailVerified: true,
                groups: ['engineering', 'dev rel'], groupsIncomplete: false },
        });

        const alternateIssuer = await finish(original, 'other-issuer-code', 'first-secret', 'https://identity.example/other-realm');
        expect(alternateIssuer.statusCode, alternateIssuer.body).toBe(409);
        const invalidNonce = await finish(original, 'bad-nonce', 'first-secret');
        expect(invalidNonce.statusCode, invalidNonce.body).toBe(409);
        expect(exchanges).toEqual(['first-code', 'bad-nonce']);

        const replacementDigest = await enroll('replacement-secret', original.entryDigest);
        const rotated = await finish(original, 'second-code', 'replacement-secret');
        expect(rotated.statusCode, rotated.body).toBe(200);
        expect(rotated.json()).toEqual(first.json());
        expect(exchanges).toEqual(['first-code', 'bad-nonce', 'second-code']);

        const firstAnswer = BrokerSignInCompletedV1Schema.parse(first.json());
        for (const [code, providerClaims, expectedGroups, groupsIncomplete] of [
            ['unrelated-group-code', { roles: ['Unrelated'] }, ['unrelated'], false],
            ['groups-not-sent-code', {}, null, false],
            ['groups-incomplete-code', { roles: ['Engineering'], _claim_names: { roles: 'source' } }, null, true],
        ] as const) {
            groupClaims = providerClaims;
            const denied = await finish(original, code, 'replacement-secret');
            expect(denied.statusCode, denied.body).toBe(200);
            expect(BrokerSignInCompletedV1Schema.parse(denied.json())).toEqual({
                ...firstAnswer, membership: 'denied',
                identity: { ...firstAnswer.identity, groups: expectedGroups, groupsIncomplete },
            });
        }

        advertisedTokenEndpoint = 'https://private.example/token';
        const privateDestination = await finish(original, 'private-endpoint-code', 'replacement-secret');
        expect(privateDestination.statusCode, privateDestination.body).toBe(409);
        expect(exchanges).toEqual([
            'first-code', 'bad-nonce', 'second-code', 'unrelated-group-code', 'groups-not-sent-code', 'groups-incomplete-code',
        ]);

        const withdrawn = await post(BROKER_WITHDRAW_ENTRY_PATH_V1, { ...scope, entryDigest: replacementDigest });
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        const metadataBeforeRefusal = metadataRequests;
        const ended = await post(BROKER_ENTRIES_PATH_V1, original);
        expect(ended.statusCode, ended.body).toBe(403);
        expect(metadataRequests).toBe(metadataBeforeRefusal);
    } finally {
        await broker.close();
        await database.close();
    }
});
