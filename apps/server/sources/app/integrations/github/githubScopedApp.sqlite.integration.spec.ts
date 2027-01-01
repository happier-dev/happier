import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import {
    HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
    computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1,
    createBrokerPressSigningInputV1, type BrokerPressV1, type BrokerScopedEntryHeaderV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_OAUTH_CALLBACK_PATH_V1, BROKER_OAUTH_STATE_PLACEHOLDER_V1, resolveBrokerOAuthCallbackV1,
    computeBrokerOAuthStateDigestV1, createBrokerOAuthActivationSigningInputV1, openBrokerOAuthAnswerV1, readBrokerOAuthAppReturnV1,
} from '@happier-dev/protocol/broker/brokerOAuthV1';
import {
    BrokerScopedPermissionV1Schema, HOME_BROKER_PERMISSIONS_PATH_V1, computeBrokerPermissionDigestV1, createBrokerPermissionSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import {
    createGitHubAppBrokerSignInSettingsV1, GITHUB_APP_BROKER_ACTIONS_V1, GITHUB_APP_BROKER_PERMISSION_ACTIONS_V1,
    GITHUB_APP_CLONE_CREDENTIAL_PATH_V1, GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1,
} from '@happier-dev/protocol/identity/githubApps';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { signMachineInstallationBindingV1, signMachineInstallationBindingV3 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { sealBrokerEntrySecret } from '@/app/deployments/privateBroker/privateBrokerEntrySecret';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { preparePluginWebhookSignatureVerifierV1 } from '@/app/plugins/webhooks/ingest';
import { resolveSignedSharedWebhookRouteInTxV1 } from '@/app/plugins/webhooks/routeStore';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { readGitHubScopedApp } from './githubAppHomeClient';
import { renderGitHubAppManifestSubmissionPage } from './githubManagedAppManifest';
import { createGitHubAppRegistration, updateGitHubAppRegistration } from './githubManagedAppLifecycle';

const requireBrowserTests = createRequire(new URL('../../../../../../packages/tests/package.json', import.meta.url));

const pluginId = GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId;
const actionId = (localId: string) => formatQualifiedPluginActionId({ pluginId, localId });

it.each([
    { kind: 'home', enrollmentMode: 'manifest' },
    { kind: 'team', enrollmentMode: 'manifest' },
    { kind: 'team', enrollmentMode: 'manual' },
] as const)('keeps $kind App custody in the private service after $enrollmentMode enrollment', async ({ kind, enrollmentMode }) => {
    const usesManifest = enrollmentMode === 'manifest';
    const brokerId = 'github-fixture';
    const origin = 'https://broker.github-fixture.example';
    const callbackUrl = origin + BROKER_OAUTH_CALLBACK_PATH_V1;
    const appCallbackUrl = 'https://happier.fixture/oauth/connected-account/callback';
    const githubHost = kind === 'team' ? 'https://github.enterprise.example' : 'https://github.com';
    const githubCallback = resolveBrokerOAuthCallbackV1(callbackUrl, githubHost)!.href;
    const apiOrigin = kind === 'team' ? githubHost : 'https://api.github.com';
    const submissionToken = randomBytes(32).toString('base64url');
    const registrationId = 'registration-one';
    const opaqueRouteId = randomUUID();
    const homeSecret = 'github-fixture-home-secret';
    const serviceSecret = 'github-fixture-service-secret';
    const renewedSecret = 'github-fixture-renewed-secret';
    const storage = await createLightSqliteHarness({
        initAuth: true, initEncrypt: true, tempDirPrefix: 'scoped-github-app-',
        env: {
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submissionToken,
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.github-fixture.example',
            ...(kind === 'home' ? {
                HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID: registrationId,
                HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID: opaqueRouteId,
            } : {}),
        },
    });
    const homeId = await readCurrentServerIdentityId();
    if (!homeId) throw new Error('Test Home needs an identity');
    const { id: accountId } = await db.account.create({ data: { homeRole: kind === 'home' ? 'owner' : 'member', encryptionMode: 'plain' } });
    const { id: memberId } = await db.account.create({ data: { homeRole: 'member', encryptionMode: 'plain' } });
    const owner = kind === 'home' ? { kind } : { kind, teamId: (await db.team.create({ data: {
        name: 'GitHub App Team', memberships: { create: [{ accountId, role: 'owner' }, { accountId: memberId, role: 'member' }] },
    } })).id };
    const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
    const memberToken = await createAccountTokenForTests(memberId, { kind: 'account', authority: 'present_user' });
    const database = await createBrokerTestDatabase();
    const wrapping = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'github-key', publicKey: wrapping.publicKey, privateKey: wrapping.secretKey };
    const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const clientSecret = 'github-private-client';
    const providerToken = 'github-private-installation-token';
    const calls: string[] = [];
    const minted: { repository_ids: number[]; permissions: Record<string, string> }[] = [];
    const mintedToken = 'fixture-narrowed-repository-token';
    let selectedRepositoryIsPrivate = false;
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: database.url, brokerId, key, proofLifetimeMs: 55_000, submissionTokens: [{ homeId, token: submissionToken }],
        oauthCallbackUrl: callbackUrl, oauthAppCallbackUrl: appCallbackUrl,
        resolveProviderAddresses: async (hostname) => hostname === 'private.github.example' ? ['10.0.0.2'] : ['1.1.1.1'],
        async fetchProvider(target, init) {
            const url = new URL(String(target));
            const path = url.pathname.replace(/^\/api\/v3/u, '');
            calls.push(url.origin + path);
            expect(url.origin).toBe(apiOrigin);
            if (path === '/app-manifests/fixture-code/conversions') {
                expect(init?.method).toBe('POST');
                return Response.json({ id: 70, slug: 'fixture-app', client_id: 'fixture-client', client_secret: clientSecret,
                    pem: privateKey, webhook_secret: kind === 'home' ? serviceSecret : null, owner: { id: 90, login: 'Acme' } });
            }
            const authorization = new Headers(init?.headers).get('authorization');
            if (path === '/app') {
                expect(authorization).toMatch(/^bearer ey/i);
                return Response.json({ id: 70, slug: 'fixture-app', client_id: 'fixture-client', owner: { id: 90, login: 'Acme' } });
            }
            if (path === '/app/installations/80') {
                expect(authorization).toMatch(/^bearer ey/i);
                return Response.json({ id: 80, app_id: 70, account: { type: 'Organization', id: 90, login: 'Acme' },
                    permissions: { members: 'read' }, events: [], repository_selection: 'all' });
            }
            if (path === '/app/installations/80/access_tokens') {
                const body = init?.body;
                const text = body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body);
                const request = JSON.parse(text);
                if (request.repository_ids) {
                    if (request.repository_ids[0] !== 41) return Response.json({ message: 'Unknown repository' }, { status: 422 });
                    if (Object.keys(request.permissions).length > 1) minted.push(request);
                    return Response.json({ token: mintedToken, expires_at: new Date(Date.now() + 40_000).toISOString() });
                }
                expect(request).toEqual({ permissions: { members: 'read' } });
                return Response.json({ token: providerToken });
            }
            if (path === '/installation/repositories') {
                expect(authorization).toMatch(new RegExp('^(token|bearer) ' + mintedToken + '$', 'i'));
                return Response.json({ repositories: [{ id: 41, private: selectedRepositoryIsPrivate }] });
            }
            expect(authorization).toMatch(new RegExp('^(token|bearer) ' + providerToken + '$', 'i'));
            if (path === '/orgs/acme/members') return Response.json([{ id: 25, login: 'member' }]);
            if (path === '/orgs/Acme/memberships/member') return Response.json({ state: 'active', user: { id: 25 } });
            throw new Error('Unexpected provider request');
        },
    });
    const home = createAuthenticatedTestApp({ authentication: 'real' });
    const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
        const url = new URL(String(target));
        expect(url.origin).toBe(origin);
        const result = await broker.app.inject({ method: 'POST', url: url.pathname, payload: String(init?.body),
            headers: Object.fromEntries(new Headers(init?.headers)) });
        return new Response(result.body, { status: result.statusCode });
    });
    try {
        registerHomeBrokerRoutes(home);
        const post = (url: string, payload: object, bearer = token) => home.inject({
            method: 'POST', url, payload, headers: { authorization: 'Bearer ' + bearer },
        });
        const recoverySecret = randomBytes(32);
        const signer = deriveAccountSigningSeedV2(recoverySecret);
        const sign = async (value: Uint8Array, seed = signer) =>
            Buffer.from(await signAccountMlDsa65(value, seed, randomBytes)).toString('base64url');
        const header = {
            v: 1, brokerId, homeId, owner, entryId: randomUUID(), entryVersion: 1,
            ref: { service: { pluginId, localId: 'managed-app' }, accountId: registrationId },
            authenticationModeId: usesManifest ? 'githubAppManifest' : 'githubApp', destination: githubHost,
            settings: { signIn: createGitHubAppBrokerSignInSettingsV1('https://home.github-fixture.example'),
                ...(usesManifest ? { appName: 'Fixture App', publicServerUrl: 'https://home.github-fixture.example',
                    githubOwner: { kind: 'organization', login: 'Acme' } } : { githubAppId: '70' }) },
            ownerSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(signer)).toString('base64url'),
        } satisfies BrokerScopedEntryHeaderV1;
        const prepareEnrollment = async (target: BrokerScopedEntryHeaderV1, githubHost: string, githubAppId = '70', webhookSecret?: string) => {
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(target, key.keyId), {
                credentialValues: { privateKey, clientSecret, ...(webhookSecret ? { webhookSecret } : {}) },
                configurationValues: { githubHost, githubAppId, githubClientId: 'fixture-client', githubAppSlug: 'fixture-app' },
            });
            const entry = { ...target, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            return { entry, sealedSecret, signature: await sign(createBrokerEntrySigningInputV1(entry)) };
        };
        const state = randomBytes(32).toString('base64url');
        const deviceSeed = randomBytes(32);
        const answerKey = randomBytes(32);
        const completion = {
            stateDigest: computeBrokerOAuthStateDigestV1(state), callbackUrl: githubCallback,
            activationSigningPublicKey: Buffer.from(await deriveAccountMlDsa65PublicKey(deviceSeed)).toString('base64url'),
        };
        const prepareManifest = async () => {
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId), {
                answerKey: answerKey.toString('base64url'), configurationValues: {},
            });
            const entry = { ...header, completion, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            return { entry, sealedSecret, signature: await sign(createBrokerEntrySigningInputV1(entry)) };
        };
        const enrollment = usesManifest ? await prepareManifest() : await prepareEnrollment(header, githubHost);
        const enrolled = await post(HOME_BROKER_ENTRIES_PATH_V1, enrollment);
        expect(enrolled.statusCode, enrolled.body).toBe(201);
        const { entryDigest } = enrolled.json();
        if (usesManifest) {
            const started = openBrokerOAuthAnswerV1(answerKey, enrolled.json());
            expect(started).toMatchObject({ status: 'awaitingOAuth' });
            if (started?.status !== 'awaitingOAuth') throw new Error('Expected to open the form on the initiating device');
            const location = new URL(started.authorizationUrl);
            expect(location.origin + location.pathname).toBe(githubHost + '/organizations/Acme/settings/apps/new');
            expect(location.searchParams.get('state')).toBe(BROKER_OAUTH_STATE_PLACEHOLDER_V1);
            const manifest = JSON.parse(started.form?.manifest ?? '');
            expect(manifest).toMatchObject({ redirect_url: githubCallback, callback_urls: [githubCallback], name: 'Fixture App' });
            location.searchParams.set('state', state);
            const providerReturn = new URL(manifest.redirect_url);
            providerReturn.searchParams.set('state', location.searchParams.get('state') ?? '');
            providerReturn.searchParams.set('code', 'fixture-code');
            const follow = (url: URL) => broker.app.inject({ method: 'GET', url: url.pathname + url.search });
            const wrongState = new URL(providerReturn);
            wrongState.searchParams.set('state', randomBytes(32).toString('base64url'));
            expect((await follow(wrongState)).headers.location).toBe(appCallbackUrl);
            for (const address of [callbackUrl, resolveBrokerOAuthCallbackV1(callbackUrl, 'https://other-github.example')!.href]) {
                const foreignReturn = new URL(address);
                foreignReturn.search = providerReturn.search;
                expect((await follow(foreignReturn)).headers.location).toBe(appCallbackUrl);
            }
            expect(calls).toEqual([]);

            let browserReturn: string;
            if (process.env.HAPPIER_SCOPED_GITHUB_APP_BROWSER === '1') {
                const { chromium } = requireBrowserTests('@playwright/test') as Readonly<{
                    chromium: typeof import('@playwright/test')['chromium'];
                }>;
                const browser = await chromium.launch();
                try {
                    const page = await browser.newPage();
                    const landing = 'https://happier.fixture/manifest';
                    // Playwright routes the first request of a redirect chain. Navigate each intercepted response
                    // from its document so Chromium makes all three independently observable requests.
                    const browserNavigation = (url: string) => ({
                        contentType: 'text/html',
                        body: '<!doctype html><script>location.assign(' + JSON.stringify(url).replaceAll('<', '\\u003c') + ')</script>',
                    });
                    await page.route(landing, route => route.fulfill({
                        contentType: 'text/html',
                        body: renderGitHubAppManifestSubmissionPage(
                            { submitUrl: location.href, manifest: started.form!.manifest! }, 'fixture-nonce'),
                    }));
                    await page.route(url => url.origin === githubHost, async route => {
                        expect(route.request().method()).toBe('POST');
                        const form = new URLSearchParams(route.request().postData() ?? '');
                        expect(JSON.parse(form.get('manifest') ?? '')).toEqual(manifest);
                        expect(new URL(route.request().url()).searchParams.get('state')).toBe(state);
                        await route.fulfill(browserNavigation(providerReturn.href));
                    });
                    await page.route(url => url.origin === origin, async route => {
                        const reply = await follow(new URL(route.request().url()));
                        expect(reply.statusCode, reply.body).toBe(303);
                        await route.fulfill(browserNavigation(String(reply.headers.location)));
                    });
                    await page.route(url => url.origin + url.pathname === appCallbackUrl, route =>
                        route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>App callback</title>' }));
                    const returned = page.waitForURL(url => url.origin + url.pathname === appCallbackUrl);
                    await page.goto(landing, { waitUntil: 'commit' });
                    await returned;
                    browserReturn = page.url();
                } finally {
                    await browser.close();
                }
            } else {
                const redirect = await follow(providerReturn);
                expect(redirect.statusCode, redirect.body).toBe(303);
                browserReturn = String(redirect.headers.location);
            }
            const returned = readBrokerOAuthAppReturnV1(browserReturn, appCallbackUrl);
            expect(returned).toMatchObject({ entryDigest });
            if (!returned) throw new Error('Expected the Broker browser return');
            const activationInput = createBrokerOAuthActivationSigningInputV1(returned);
            const activation = { entry: enrollment.entry, signature: enrollment.signature, returnValue: returned.returnValue };
            expect((await post(HOME_BROKER_ENTRIES_PATH_V1, activation)).statusCode).toBe(403);
            expect((await post(HOME_BROKER_ENTRIES_PATH_V1, {
                ...activation, activationSignature: await sign(activationInput, randomBytes(32)),
            })).statusCode).toBe(403);
            const request = { ...activation, activationSignature: await sign(activationInput, deviceSeed) };
            const connected = await post(HOME_BROKER_ENTRIES_PATH_V1, request);
            expect(connected.statusCode, connected.body).toBe(201);
            expect(openBrokerOAuthAnswerV1(answerKey, connected.json())).toMatchObject({
                status: 'connected', providerAccountId: '70', displayName: 'fixture-app', details: { githubClientId: 'fixture-client' },
            });
            expect(openBrokerOAuthAnswerV1(randomBytes(32), connected.json())).toBeNull();
            expect(connected.body).not.toMatch(/fixture-client|github-private-|PRIVATE KEY/u);
            expect((await post(HOME_BROKER_ENTRIES_PATH_V1, request)).json()).toEqual(connected.json());
            const wrongReturn = { ...returned, returnValue: randomBytes(32).toString('base64url') };
            expect((await post(HOME_BROKER_ENTRIES_PATH_V1, {
                ...activation, returnValue: wrongReturn.returnValue,
                activationSignature: await sign(createBrokerOAuthActivationSigningInputV1(wrongReturn), deviceSeed),
            })).statusCode).toBe(403);
            expect((await follow(providerReturn)).headers.location).toBe(appCallbackUrl);
            expect(calls).toEqual([apiOrigin + '/app-manifests/fixture-code/conversions']);
        }
        const installation = { registrationId: 'registration-one', githubInstallationId: '80', githubOrganizationId: '90' };
        const signedJob = async (operation: string, input: object, seed = signer, digest = entryDigest) => {
            const issuedAt = Date.now();
            const request: BrokerPressV1 = {
                v: 1, homeId, brokerId, issuedAt, expiresAt: issuedAt + 50_000, operationId: randomUUID(),
                requester: { accountId, sessionId: null }, entries: [{ entryDigest: digest }], actionId: actionId(operation),
                inputDigest: computeActionInputApprovalDigestV1(actionId(operation), input),
            };
            return { input, press: { request, signature: await sign(createBrokerPressSigningInputV1(request), seed) } };
        };
        const permit = async (digest: string, actions = GITHUB_APP_BROKER_PERMISSION_ACTIONS_V1) => {
            const scopedPermission = BrokerScopedPermissionV1Schema.parse({
                v: 1, homeId, brokerId, owner, permissionId: randomUUID(), entryDigest: digest,
                signingPublicKey: header.ownerSigningPublicKey, actions: [...actions],
            });
            const answer = await post(HOME_BROKER_PERMISSIONS_PATH_V1, {
                scopedPermission, signature: await sign(createBrokerPermissionSigningInputV1(scopedPermission)),
            });
            expect(answer.statusCode, answer.body).toBe(201);
            return { v: 1 as const, homeId, brokerId, owner, entryDigest: digest, permissionId: scopedPermission.permissionId,
                permissionDigest: computeBrokerPermissionDigestV1(scopedPermission) };
        };
        const reference = await permit(entryDigest);
        if (kind === 'home') {
            const actor = { actorAccountId: accountId, owner };
            const created = await createGitHubAppRegistration({
                ...actor, registrationId, input: { githubHost, githubAppId: 70n, githubClientId: 'fixture-client',
                    secrets: { v: 1, privateKey, clientSecret, webhookSecret: homeSecret } },
            });
            if (created.status !== 'created') throw new Error(created.status);
            await inTx(tx => resolveSignedSharedWebhookRouteInTxV1(tx, {
                opaqueRouteId, contribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
                verifierKind: 'github_hmac_sha256_v1', initialSecret: homeSecret,
            }));

            const deliver = async (secret: string) => {
                const rawBody = Buffer.from(JSON.stringify({ installation: { id: 80 } }));
                const providerDeliveryId = randomUUID();
                const prepared = await preparePluginWebhookSignatureVerifierV1({
                    opaqueRouteId, headers: {
                        'x-github-delivery': providerDeliveryId, 'x-github-event': 'push',
                        'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex'),
                    },
                });
                if (prepared.kind !== 'ready') return prepared;
                prepared.verifier.update(rawBody);
                return prepared.verifier.verify(rawBody);
            };
            expect.soft(await deliver(homeSecret)).toHaveProperty('credentialVersionId');

            const move = await updateGitHubAppRegistration({
                ...actor, registrationId, expectedRevision: created.registration.revision, patch: { secrets: { broker: reference } },
            });
            if (move.status !== 'updated') throw new Error(move.status);
            expect.soft(await deliver(serviceSecret)).toMatchObject({ sharedGithubVerifier: { entryDigest } });
            expect.soft(await deliver(homeSecret)).toBeNull();

            const replaced = await post(HOME_BROKER_ENTRIES_PATH_V1, await prepareEnrollment({
                ...header, entryId: randomUUID(), replaces: entryDigest, authenticationModeId: 'githubApp',
                settings: { signIn: header.settings.signIn, githubAppId: '70' },
            }, githubHost, '70', renewedSecret));
            expect(replaced.statusCode, replaced.body).toBe(201);
            expect(replaced.json().entryDigest).not.toBe(entryDigest);
            const saved = await updateGitHubAppRegistration({
                ...actor, registrationId, expectedRevision: move.registration.revision, patch: { secrets: { broker: reference } },
            });
            expect(saved.status).toBe('updated');
            expect.soft(await deliver(renewedSecret)).toMatchObject({ sharedGithubVerifier: { entryDigest } });
            expect.soft(await deliver(serviceSecret)).toBeNull();
        }
        const app = await readGitHubScopedApp(reference, 'describe', {});
        expect(app).toEqual({ registrationId: 'registration-one', githubHost, githubAppId: '70', githubClientId: 'fixture-client',
            githubAppSlug: 'fixture-app', githubOwnerId: '90', githubOwnerLogin: 'Acme',
            clientSecretConfigured: true, webhookSecretConfigured: kind === 'home' });
        const evidence = await readGitHubScopedApp(reference, 'verifyInstallation', { githubInstallationId: '80' });
        expect(evidence).toMatchObject({ ok: true, evidence: {
            githubAppId: '70', githubInstallationId: '80', githubOrganizationId: '90', githubOrganizationLogin: 'Acme',
        } });
        const directory = await readGitHubScopedApp(reference, 'directory', {
            githubInstallationId: '80', organizationLogin: 'Acme', page: 1, perPage: 20, resource: { kind: 'organization_members' },
        });
        expect(directory).toMatchObject({ ok: true, items: [{ login: 'member' }] });
        const membership = await readGitHubScopedApp(reference, 'membership', {
            githubInstallationId: '80', githubOrganizationLogin: 'Acme', githubUserId: '25', githubUserLogin: 'member',
        });
        expect(membership).toEqual({ status: 'active' });
        expect(JSON.stringify([app, evidence, directory, membership])).not.toMatch(/github-private-|PRIVATE KEY/u);
        expect((await database.database.query('SELECT count(*)::int AS count FROM broker_operation')).rows).toEqual([{ count: 0 }]);
        const before = calls.length;
        if (!usesManifest) {
            // The signed App ID stays the old one, but the sealed keys belong to another App.
            const otherApp = await post(HOME_BROKER_ENTRIES_PATH_V1, await prepareEnrollment(
                { ...header, entryId: randomUUID(), replaces: entryDigest }, githubHost, '71'));
            expect(otherApp.json()).toMatchObject({ ok: false, errorCode: 'github_app_mismatch' });
        }
        expect((await post(HOME_BROKER_ENTRIES_PATH_V1, enrollment, memberToken)).statusCode).toBe(403);
        expect((await post(HOME_BROKER_JOBS_PATH_V1, { input: installation })).statusCode).toBe(403);
        // A person can't use the Home's standing permission, and the Home can't go beyond it.
        expect((await post(HOME_BROKER_JOBS_PATH_V1, {
            scopedRead: { ...reference, actionId: GITHUB_APP_BROKER_ACTIONS_V1.directory }, input: {},
        })).statusCode).toBe(403);
        const describeOnly = await permit(entryDigest, [GITHUB_APP_BROKER_ACTIONS_V1.describe]);
        for (const refusedReference of [describeOnly, { ...reference, permissionDigest: describeOnly.permissionDigest },
            { ...reference, owner: kind === 'home' ? { kind: 'team' as const, teamId: 'another-team' } : { kind: 'home' as const } }]) {
            await expect(readGitHubScopedApp(refusedReference, 'verifyInstallation', { githubInstallationId: '80' }))
                .rejects.toMatchObject({ failure: { code: 'installation_unavailable' } });
        }
        expect(calls).toHaveLength(before);
        if (kind === 'team' && !usesManifest) {
            const mismatched = await post(HOME_BROKER_ENTRIES_PATH_V1,
                await prepareEnrollment({ ...header, entryId: randomUUID() }, 'https://other.github.example'));
            expect(mismatched.statusCode, mismatched.body).toBe(201);
            await expect(readGitHubScopedApp(await permit(mismatched.json().entryDigest), 'describe', {}))
                .rejects.toMatchObject({ refusal: 'github_app_origin_mismatch' });
            const privateHost = 'https://private.github.example';
            const privateEntry = await post(HOME_BROKER_ENTRIES_PATH_V1,
                await prepareEnrollment({ ...header, entryId: randomUUID(), destination: privateHost }, privateHost));
            expect(privateEntry.statusCode, privateEntry.body).toBe(201);
            await expect(readGitHubScopedApp(await permit(privateEntry.json().entryDigest), 'verifyInstallation', { githubInstallationId: '80' }))
                .resolves.toMatchObject({ ok: false });
            expect(calls).toHaveLength(before);
        }
        if (kind === 'team' && !usesManifest) {
            const controllerKey = installationKeyPairFixture();
            const receiver = await createXWingDraft11Recipient(randomBytes(32));
            const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
            const recipient = {
                v: 1 as const, homeId, accountId, machineId: 'recipient-machine', installationId: 'recipient-installation',
                installationMlDsa65Pk: toBase64Url(installationKeyPairFixture().publicKey),
                installationXWingPk: toBase64Url(receiver.publicKey),
            };
            const created = await signMachineInstallationBindingV1({
                payload: recipient, recoverySecret, accountMlDsa65Pk: header.ownerSigningPublicKey, randomBytes,
            });
            const controller = await signMachineInstallationBindingV1({
                payload: { ...recipient, machineId: 'controller-machine', installationId: 'controller-installation',
                    installationXWingPk: toBase64Url(key.publicKey),
                    installationMlDsa65Pk: toBase64Url(controllerKey.publicKey) },
                recoverySecret, accountMlDsa65Pk: header.ownerSigningPublicKey, randomBytes,
            });
            if (!created || !controller) throw new Error('Expected bindings signed by the admitted Account');
            const restricted = signMachineInstallationBindingV3({
                payload: recipient, approver: controller, approverInstallationSecretKey: controllerKey.secretKey, signMessage: signMachineInstallationMessage,
            });
            const operation = 'managed-app/repository-credential';
            const original = { ...installation, repositoryId: '41', purpose: 'channels', recipient, binding: created };
            for (const [input, code] of [
                [{ ...original, binding: controller }, 'target_unavailable'],
                [{ ...original, registrationId: 'wrong-App' }, 'github_app_mismatch'],
            ] as const) {
                const priorCalls = calls.length;
                const refused = await post(HOME_BROKER_JOBS_PATH_V1, await signedJob(operation, input));
                expect(refused.statusCode, refused.body).toBe(409);
                expect(refused.json()).toMatchObject({ errorCode: code });
                expect(calls).toHaveLength(priorCalls);
            }
            const wrongRepository = await post(HOME_BROKER_JOBS_PATH_V1, await signedJob(operation, { ...original, repositoryId: '42' }));
            expect(wrongRepository.json()).toMatchObject({ errorCode: 'github_repository_unavailable' });
            expect(minted).toEqual([]);
            selectedRepositoryIsPrivate = true;
            const privateClone = await post(HOME_BROKER_JOBS_PATH_V1, await signedJob(operation, { ...original, purpose: 'clone' }));
            expect(privateClone.json()).toMatchObject({ errorCode: 'github_account_access_required' });
            expect(minted).toEqual([]);
            selectedRepositoryIsPrivate = false;
            for (const [purpose, binding, route] of [
                ['channels', created, GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1],
                ['clone', restricted, GITHUB_APP_CLONE_CREDENTIAL_PATH_V1],
            ] as const) {
                const press = await signedJob(operation, { ...original, purpose, binding });
                const result = await post(HOME_BROKER_JOBS_PATH_V1, press);
                expect(result.statusCode, result.body).toBe(200);
                expect(result.body).not.toContain(mintedToken);
                const envelope = Buffer.from(result.json().result.sealedCredential, 'base64');
                const context = new TextEncoder().encode(route);
                const opened = await openXWingBoxV1WithPortableKem({ envelope, recipient: receiver, purpose: 'team-credential', context });
                expect(JSON.parse(new TextDecoder().decode(opened!))).toMatchObject({
                    token: mintedToken, githubInstallationId: '80', botLogin: 'fixture-app[bot]',
                });
                await expect(openXWingBoxV1WithPortableKem({ envelope, recipient: wrapping, purpose: 'team-credential', context })).resolves.toBeNull();
                const now = calls.length;
                expect((await post(HOME_BROKER_JOBS_PATH_V1, press)).json()).toEqual(result.json());
                expect(calls).toHaveLength(now);
                const stored = await database.database.query('SELECT * FROM broker_operation WHERE operation_id = $1', [press.press.request.operationId]);
                expect(stored.rows).toHaveLength(1);
                expect(JSON.stringify(stored.rows[0])).not.toContain(mintedToken);
            }
            expect(minted).toEqual([
                { repository_ids: [41], permissions: { issues: 'write', pull_requests: 'write', metadata: 'read' } },
                { repository_ids: [41], permissions: { contents: 'read', metadata: 'read' } },
            ]);
        }
        const callsBeforeWithdrawal = calls.length;
        const withdrawn = await post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, { v: 1, homeId, brokerId, owner, entryDigest });
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        await expect(readGitHubScopedApp(reference, 'describe', {})).rejects.toMatchObject({ failure: { code: 'installation_unavailable' } });
        expect(calls).toHaveLength(callsBeforeWithdrawal);
    } finally {
        relay.mockRestore();
        await home.close();
        await broker.close();
        await database.close();
        await storage.close();
    }
});
