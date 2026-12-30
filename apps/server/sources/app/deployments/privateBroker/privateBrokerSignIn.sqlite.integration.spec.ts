import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1,
    type BrokerScopedEntryHeaderV1, type BrokerScopedEntryV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_OAUTH_CALLBACK_PATH_V1, BrokerSignInRequestV1Schema, computeBrokerOAuthStateDigestV1, resolveBrokerOAuthCallbackV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1, createBrokerPermissionSigningInputV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { closeDeploymentBrokerAccount } from './deploymentBrokerGrantClose';
import { readHomeBrokerSignIn, startHomeBrokerSignIn } from './submitPrivateBrokerOperation';
import type { HostedBrokerOAuth, HostedBrokerSignIn } from './privateBrokerOAuth';

it('settles concurrent Home sign-ins against the fixed scoped permission and consumes each outcome once', async () => {
    const brokerId = 'signin-broker';
    const brokerOrigin = 'https://signin-broker.example';
    const callbackUrl = brokerOrigin + BROKER_OAUTH_CALLBACK_PATH_V1;
    const returnUrl = 'https://home.example/signin/return';
    const issuer = 'https://identity.example';
    const otherIssuer = 'https://other-identity.example';
    const appCallbackUrl = 'https://app.example/oauth/connected-account/callback';
    const pluginId = 'test.identity';
    const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'signin' });
    const binding = { issuer, organization: 'organization', connection: 'organization-sso', group: 'allowed' };
    const owner = { kind: 'home' } as const;
    const token = randomBytes(32).toString('base64url');
    const storage = await createLightSqliteHarness({ initAuth: true, initEncrypt: true,
        tempDirPrefix: 'broker-signin-', env: { HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: token } });
    const database = await createBrokerTestDatabase();
    const homeId = await readCurrentServerIdentityId();
    if (!homeId) throw new Error('Missing Home identity');
    const account = await db.account.create({ data: { homeRole: 'owner', encryptionMode: 'plain' } });
    const bearer = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
    const wrapping = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'secret-key', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
    const calls: string[] = [];
    const signIn: HostedBrokerSignIn = {
        actionId,
        authenticationModeIds: { sso: ['manual', 'browser'] },
        async begin(input) {
            await input.http.request({ url: `${input.destination}/configuration`, redirect: 'error' });
            const authorizationUrl = new URL(`${input.destination}/authorize`);
            authorizationUrl.search = new URLSearchParams({ state: input.state, code_challenge: input.pkce.challenge, redirect_uri: input.callbackUrl }).toString();
            return { authorizationUrl: authorizationUrl.href, attemptCredentials: { nonce: input.state } };
        },
        async complete(input) {
            expect(input.attemptCredentials.nonce).toBe(input.state);
            expect(input.pkceVerifier).toBeTruthy();
            const response = await input.http.request({ url: `${input.destination}/token/${input.code}`, redirect: 'error', headers: { authorization: input.credentialValues.secret! } });
            if (input.code === 'provider-refused') throw new PluginError({ code: 'identity_fixture_denied' });
            const profile = JSON.parse(new TextDecoder().decode(response.body));
            return { identity: { issuer, subject: profile.subject }, membership: profile.group === binding.group ? 'allowed' as const : 'denied' as const };
        },
    };
    const contribution = { pluginId, operations: [], readCredentialLifecycle: () => undefined, signIn: [signIn],
        readOAuth: (service: string, mode: string) => service === 'sso' && mode === 'browser' ? browserEnrolment : undefined };
    const browserEnrolment: HostedBrokerOAuth = {
        async begin({ state, callbackUrl: redirect }) {
            const authorizationUrl = new URL(`${issuer}/authorize`);
            authorizationUrl.search = new URLSearchParams({ state, redirect_uri: redirect }).toString();
            return { authorizationUrl: authorizationUrl.href, attemptCredentials: {} };
        },
        async complete() {
            return { providerAccountId: 'organization-sso', displayName: null,
                credentialValues: { secret: 'stored-provider-secret' }, configurationValues: {} };
        },
    };
    const broker = await createPrivateDeploymentBroker({ databaseUrl: database.url, brokerId, key,
        proofLifetimeMs: 55_000, submissionTokens: [{ homeId, token }], hostedContributions: [contribution],
        oauthCallbackUrl: callbackUrl, oauthAppCallbackUrl: appCallbackUrl,
        resolveProviderAddresses: async () => ['1.1.1.1'], async fetchProvider(target, init) {
            const url = new URL(String(target));
            expect([issuer, otherIssuer]).toContain(url.origin);
            calls.push(url.pathname);
            if (url.pathname === '/configuration') return Response.json({});
            expect(new Headers(init?.headers).get('authorization')).toBe('stored-provider-secret');
            return Response.json({ subject: url.pathname.split('/').at(-1), group: 'allowed', accessToken: 'provider-token' });
        } });
    const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
        const url = new URL(String(target));
        expect(url.origin).toBe(brokerOrigin);
        const result = await broker.app.inject({ method: 'POST', url: url.pathname, payload: String(init?.body),
            headers: Object.fromEntries(new Headers(init?.headers)) });
        return new Response(result.body, { status: result.statusCode, headers: { 'cache-control': String(result.headers['cache-control'] ?? '') } });
    });
    function createHome() {
        const home = createAuthenticatedTestApp({ authentication: 'real' });
        registerHomeBrokerRoutes(home);
        // Bypass only the user-facing login choice, which differs by Home consumer.
        home.post('/fixture/signin', async (request, reply) => {
            const input = BrokerSignInRequestV1Schema.parse(request.body);
            const signal = new AbortController().signal;
            const result = await (input.kind === 'signIn.start' ? startHomeBrokerSignIn(input, signal) : readHomeBrokerSignIn(input, signal));
            return reply.code(result.status).send(result.body);
        });
        return home;
    }
    let home = createHome();
    try {
        const admin = (url: string, payload: object) => home.inject({ method: 'POST', url, payload, headers: { authorization: 'Bearer ' + bearer } });
        const seed = randomBytes(32);
        const sign = async (value: Uint8Array) => Buffer.from(await signAccountMlDsa65(value, seed, randomBytes)).toString('base64url');
        const scope = { v: 1 as const, homeId, brokerId, owner };
        const invoke = (payload: object) => home.inject({ method: 'POST', url: '/fixture/signin', payload });
        const ownerSigningPublicKey = Buffer.from(await deriveAccountMlDsa65PublicKey(seed)).toString('base64url');
        async function connect(accountId: string, destination: string, completion?: BrokerScopedEntryV1['completion']) {
            const header = { ...scope, entryId: randomUUID(), entryVersion: 1, authenticationModeId: completion ? 'browser' : 'manual', destination,
                ownerSigningPublicKey, ref: { service: { pluginId, localId: 'sso' }, accountId },
                settings: { signIn: { [actionId]: { binding, returnUrl } } },
            } satisfies BrokerScopedEntryHeaderV1;
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), {
                configurationValues: {},
                ...(completion ? { answerKey: randomBytes(32).toString('base64url') } : { credentialValues: { secret: 'stored-provider-secret' } }),
            });
            const entry = { ...header, ...(completion ? { completion } : {}), sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const enrollment = await admin(HOME_BROKER_ENTRIES_PATH_V1, { entry, sealedSecret, signature: await sign(createBrokerEntrySigningInputV1(entry)) });
            expect(enrollment.statusCode, enrollment.body).toBe(201);
            const { entryDigest } = enrollment.json();
            const grant = { ...scope, entryDigest, signingPublicKey: ownerSigningPublicKey, permissionId: randomUUID(), actions: [actionId] };
            const permissionAnswer = await admin(HOME_BROKER_PERMISSIONS_PATH_V1, { scopedPermission: grant, signature: await sign(createBrokerPermissionSigningInputV1(grant)) });
            expect(permissionAnswer.statusCode, permissionAnswer.body).toBe(201);
            const { permissionId, permissionDigest } = permissionAnswer.json();
            return { entryDigest, start: (requested = binding) => invoke({ kind: 'signIn.start', ...scope, entryDigest, actionId, binding: requested,
                permission: { permissionId, permissionDigest } }) };
        }
        const { entryDigest, start } = await connect('organization-sso', issuer);
        const read = ({ attemptDigest, returnValue }: { attemptDigest: string; returnValue: string }) =>
            invoke({ kind: 'signIn.read', v: 1, homeId, brokerId, attemptDigest, returnValue });
        const arrive = (path: string, state: string, code: string) =>
            broker.app.inject({ method: 'GET', url: path + '?' + new URLSearchParams({ state, code }) });
        const finish = (attempt: { authorizationUrl: string }, code: string) => {
            const { searchParams } = new URL(attempt.authorizationUrl);
            return arrive(new URL(searchParams.get('redirect_uri')!).pathname, searchParams.get('state')!, code);
        };
        expect((await start({ ...binding, group: 'everyone' })).statusCode).toBe(403);
        expect(calls).toEqual([]);
        // An entry whose browser part hasn't been activated by the connecting device can't sign anybody in.
        const enrolmentState = randomBytes(32).toString('base64url');
        const enrolmentCallback = resolveBrokerOAuthCallbackV1(callbackUrl, issuer)!;
        const unfinished = await connect('unfinished-sso', issuer, { stateDigest: computeBrokerOAuthStateDigestV1(enrolmentState),
            callbackUrl: enrolmentCallback.href,
            activationSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(randomBytes(32))).toString('base64url') });
        for (const path of [BROKER_OAUTH_CALLBACK_PATH_V1, resolveBrokerOAuthCallbackV1(callbackUrl, otherIssuer)!.pathname]) {
            expect((await arrive(path, enrolmentState, 'staged')).headers.location).toBe(appCallbackUrl);
        }
        expect((await arrive(enrolmentCallback.pathname, enrolmentState, 'staged')).headers.location).toContain('#brokerOAuth=' + unfinished.entryDigest);
        // The store keeps the credentials beside the attempt until activation. Move them to prove the entry's own state decides.
        const seeded = await database.database.query(
            `UPDATE broker_credential_binding AS entry SET envelope = attempt.verifier::jsonb
            FROM broker_gsc_oauth_attempt AS attempt WHERE entry.resource_id = attempt.resource_id
                AND entry.entry_digest = $1 AND entry.target->>'oauth' = 'waiting' RETURNING entry.entry_digest`, [unfinished.entryDigest]);
        expect(seeded.rows).toHaveLength(1);
        expect((await unfinished.start()).json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
        expect(calls).toEqual([]);

        // A code from one provider can't settle an attempt that was started for another.
        const other = await connect('other-sso', otherIssuer);
        const [here, there] = (await Promise.all([start(), other.start()])).map(response => new URL(response.json().authorizationUrl).searchParams);
        const paths = [here!, there!].map(query => new URL(query.get('redirect_uri')!).pathname);
        expect(new Set([...paths, BROKER_OAUTH_CALLBACK_PATH_V1]).size).toBe(3);
        expect(calls.splice(0)).toEqual(['/configuration', '/configuration']);
        for (const [query, foreignPath] of [[here!, paths[1]!], [there!, paths[0]!]] as const) {
            for (const path of [foreignPath, BROKER_OAUTH_CALLBACK_PATH_V1]) {
                expect((await arrive(path, query.get('state')!, 'mixed-up')).headers.location).toBe(appCallbackUrl);
            }
        }
        expect(calls).toEqual([]);

        const pending = await Promise.all([start(), start()]);
        for (const response of pending) expect(response.statusCode, response.body).toBe(201);
        const [alice, bob] = pending.map(response => response.json());
        expect(alice.attemptDigest).not.toBe(bob.attemptDigest);
        expect(new URL(alice.authorizationUrl).searchParams.get('code_challenge')).not.toBe(new URL(bob.authorizationUrl).searchParams.get('code_challenge'));
        expect((await read(alice)).json()).toMatchObject({ errorCode: 'oauth_state_unavailable' });
        // The Home has no process-local attempt. Both browser returns arrive at its new instance.
        await home.close();
        home = createHome();
        expect(await closeDeploymentBrokerAccount(account.id, process.env)).toBe(true);
        await db.account.delete({ where: { id: account.id } });
        const completed = await Promise.all([finish(bob, 'bob'), finish(alice, 'alice'), finish(bob, 'bob')]);
        const returns = completed.flatMap(result => typeof result.headers.location === 'string' && result.headers.location.startsWith(returnUrl)
            ? [result.headers.location] : []);
        expect(returns.sort()).toEqual([alice, bob].map(attempt => `${returnUrl}?attemptDigest=${attempt.attemptDigest}`).sort());
        expect((await read({ ...alice, returnValue: bob.returnValue })).json()).toMatchObject({ errorCode: 'oauth_state_unavailable' });
        for (const [attempt, subject] of [[alice, 'alice'], [bob, 'bob']] as const) {
            const responses = await Promise.all([read(attempt), read(attempt)]);
            expect(responses.map(response => response.statusCode).sort()).toEqual([200, 409]);
            const observed = responses.find(response => response.statusCode === 200)!;
            expect(observed.json()).toMatchObject({ identity: { subject, issuer }, membership: 'allowed' });
            expect(observed.body).not.toMatch(/provider-token|stored-provider-secret|verifier/);
            expect((await read(attempt)).json()).toMatchObject({ errorCode: 'oauth_state_unavailable' });
        }
        await finish(alice, 'replayed');
        expect(calls.toSorted()).toEqual(['/configuration', '/configuration', '/token/alice', '/token/bob']);
        const refusal = (await start()).json();
        await finish(refusal, 'provider-refused');
        expect((await read(refusal)).json()).toMatchObject({ errorCode: 'identity_fixture_denied' });
        expect((await read(refusal)).json()).toMatchObject({ errorCode: 'oauth_state_unavailable' });

        const afterClosure = await start();
        expect(afterClosure.statusCode, afterClosure.body).toBe(201);
        const withdrawal = afterClosure.json();
        // A current administrator can end the exact scoped entry and its standing permissions.
        const newAdmin = await db.account.create({ data: { homeRole: 'owner', encryptionMode: 'plain' } });
        const newBearer = await createAccountTokenForTests(newAdmin.id, { kind: 'account', authority: 'present_user' });
        expect((await home.inject({ method: 'POST', url: HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, payload: { ...scope, entryDigest },
            headers: { authorization: 'Bearer ' + newBearer } })).statusCode).toBe(200);
        const before = calls.length;
        expect((await finish(withdrawal, 'withdrawn')).headers.location).toBe(`${returnUrl}?attemptDigest=${withdrawal.attemptDigest}`);
        expect((await read(withdrawal)).json()).toMatchObject({ errorCode: 'broker_credential_withdrawn' });
        expect(calls).toHaveLength(before);
    } finally {
        relay.mockRestore();
        await home.close();
        await broker.close();
        await storage.close();
        await database.close();
    }
});
