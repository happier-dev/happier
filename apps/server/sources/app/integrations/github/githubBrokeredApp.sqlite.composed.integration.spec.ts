import { createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto';

import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    MANAGED_GITHUB_APP_ACTION_PATHS_V1, type ManagedGitHubAppOwnerV1, type ManagedGitHubAppRegistrationV1,
} from '@happier-dev/protocol/identity/githubApps';
import { MANAGED_IDENTITY_PROVIDER_ACTION_PATHS_V1 } from '@happier-dev/protocol/identity/providers';
import {
    GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, GITHUB_HOME_APP_INSTALL_PATH_V1, HOME_CHANNEL_APP_RETURN_PARAMS_V1,
} from '@happier-dev/protocol/plugins/contributions/webhooks';
import { GithubHomeAppInstallResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { expect, it, vi } from 'vitest';

import { registerAuthEntryRoute } from '@/app/api/routes/auth/registerAuthEntryRoute';
import { registerKeyChallengeAuthRoute } from '@/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { connectOAuthExternalRoutes } from '@/app/api/routes/connect/connectRoutes.oauthExternal';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { registerHomeManagedIdentityProviderRoutes } from '@/app/api/routes/home/homeManagedIdentityProviderRoutes';
import { registerGithubSharedInstallationOAuthRoutes } from '@/app/api/routes/plugins/webhooks/registerGithubSharedInstallationOAuthRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { resolveSignedSharedWebhookRouteInTxV1 } from '@/app/plugins/webhooks/routeStore';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { runEnterpriseIdentitySyncWorkerPass } from '@/app/teams/directory/runtime/worker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';

import { createDesktopSecureStorageBoundary } from '../../../../../ui/sources/dev/testkit/mocks/desktopSecureStorage';

import { readGitHubTeamMembershipObservation } from './githubAppHomeClient';
import { createGitHubAppRegistration, readGitHubAppRegistrationRuntime } from './githubManagedAppLifecycle';
import { registerManagedGitHubAppRoutes } from './githubManagedAppRoutes';

vi.mock('socket.io-client', async original =>
    (await import('../../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
// The person confirms each question of the App, such as replacing keys that can't be restored.
vi.mock('../../../../../ui/sources/modal', async () =>
    (await import('../../../../../ui/sources/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

const homeOrigin = 'https://github-home.test';
const appOrigin = 'https://github-app.test';
const brokerOrigin = 'https://github-broker.internal.test';
const homeOwner: ManagedGitHubAppOwnerV1 = { kind: 'home' };
const people = {
    admin: { id: 501, login: 'acme-admin', role: 'admin' },
    member: { id: 502, login: 'acme-member', role: 'member' },
    outsider: { id: 503, login: 'someone-else', role: null },
} as const;
type Person = keyof typeof people;

function createAppKeys(name: string) {
    return {
        privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        clientSecret: `client-secret-${name}-fixture`,
        webhookSecret: `webhook-secret-${name}-fixture`,
    };
}

/** One GitHub App with its own organization, as GitHub knows it. */
function createGitHubApp(id: number, organization: string) {
    const keys = createAppKeys(String(id));
    return {
        // GitHub accepts every private key the administrator hasn't deleted there, and one client secret.
        id, slug: `app-${id}`, clientId: `Iv1.app${id}`, keys, acceptedKeys: [keys.privateKey],
        organization: { id: id + 1_000, login: organization }, installationId: id + 2_000,
    };
}

async function openGitHubJourney(apps: ReturnType<typeof createGitHubApp>[]) {
    const submitToken = randomBytes(32).toString('base64url');
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-github-app-', env: {
        HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
        HAPPIER_WEBAPP_URL: appOrigin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
    } });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const createHomeApi = () => {
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerHomeBrokerRoutes(app);
        registerManagedGitHubAppRoutes(app);
        registerHomeManagedIdentityProviderRoutes(app);
        registerGithubSharedInstallationOAuthRoutes(app);
        registerAuthEntryRoute(app, { isEmailDeliveryReady: () => false });
        registerKeyChallengeAuthRoute(app);
        connectOAuthExternalRoutes(app);
        return app;
    };
    let homeApi = createHomeApi();
    const storage = await createBrokerTestDatabase();
    const closers: (() => unknown)[] = [
        () => home.close(), () => storage.close(), () => homeApi.close(), () => homes.reset(),
        () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); },
    ];
    const close = async () => { for (const end of closers.reverse()) await end(); };
    try {
        // Use the installed App's real custody through the desktop SDK boundary.
        const { Platform } = await import('react-native');
        const platformOS = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platformOS, value: 'web' });
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        closers.unshift(() => {
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', platformOS);
        });
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        await db.homeGovernancePolicy.create({ data: {
            id: 'home', authenticationPolicy: { v: 1, admission: 'self_service' },
            teamProviderPolicy: { v: 1, allowedTeamProviderKinds: ['github_app_identity'], teamJitAllowed: false, approvedGitHubEnterpriseOrigins: [] },
        } });
        const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = { token };
        await homes.addHome({ name: 'GitHub Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: 'plain' });
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const keyId = 'github-app-test-key';
        const pin = {
            v: 1 as const, homeOrigin, homeId, brokerId: 'github-app-broker', proofLifetimeMs: 55_000,
            wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
            callbackUrl: `${brokerOrigin}/v1/broker/oauth/callback`,
            appCallbackUrl: `${appOrigin}/oauth/connected-account/callback`,
        };
        const config = await import('../../../../../ui/sources/sync/runtime/appConfig');
        vi.spyOn(config, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: pin });

        const codes = new Map<string, { person: Person; challenge: string; app: number }>();
        const directory = { members: [people.member] as { id: number; login: string }[] };
        const github = { repositoryInstalled: true, directory, calls: [] as string[], usedKeys: [] as string[] };
        const byId = new Map(apps.map(app => [app.id, app]));
        const appThatSigned = (jwt: string) => {
            const [header, payload, signature] = jwt.split('.');
            if (!payload || !signature) return;
            const app = byId.get(Number(JSON.parse(Buffer.from(payload, 'base64url').toString()).iss));
            const key = app?.acceptedKeys.find(candidate => verify('RSA-SHA256', Buffer.from(header + '.' + payload),
                createPublicKey(candidate), Buffer.from(signature, 'base64url')));
            if (!key) return;
            github.usedKeys.push(key);
            return app;
        };
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId: pin.brokerId, proofLifetimeMs: pin.proofLifetimeMs,
            key: { keyId, publicKey, privateKey }, submissionTokens: [{ homeId, token: submitToken }],
            oauthCallbackUrl: pin.callbackUrl, oauthAppCallbackUrl: pin.appCallbackUrl,
            resolveProviderAddresses: async () => ['1.1.1.1'],
            async fetchProvider(target, init) {
                const url = new URL(String(target));
                const path = decodeURIComponent(url.pathname);
                const method = init?.method ?? 'GET';
                github.calls.push(method + ' ' + path);
                const authorization = new Headers(init?.headers).get('authorization')?.replace(/^(token|bearer) /iu, '') ?? '';
                const text = await new Response(init?.body).text();
                if (url.origin === 'https://github.com' && path === '/login/oauth/access_token') {
                    const body = JSON.parse(text);
                    const grant = codes.get(body.code);
                    codes.delete(body.code);
                    if (!grant) return Response.json({ error: 'bad_verification_code' });
                    const app = byId.get(grant.app)!;
                    expect(body).toMatchObject({ client_id: app.clientId, client_secret: app.keys.clientSecret });
                    expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(grant.challenge);
                    return Response.json({ access_token: 'user-token-' + grant.person });
                }
                expect(url.origin).toBe('https://api.github.com');
                if (path === '/user') {
                    const person = people[authorization.replace('user-token-', '') as Person];
                    return Response.json({ id: person.id, login: person.login, name: 'A person', avatar_url: 'https://example.test/a.png' });
                }
                const conversion = /^\/app-manifests\/created-(\d+)\/conversions$/u.exec(path);
                if (conversion) {
                    const app = byId.get(Number(conversion[1]))!;
                    return Response.json({ id: app.id, slug: app.slug, client_id: app.clientId, client_secret: app.keys.clientSecret,
                        pem: app.keys.privateKey, webhook_secret: app.keys.webhookSecret, owner: app.organization });
                }
                const signedBy = authorization.startsWith('installation-token-')
                    ? byId.get(Number(authorization.slice('installation-token-'.length)))
                    : appThatSigned(authorization);
                if (!signedBy) return Response.json({ message: 'Bad credentials' }, { status: 401 });
                const { organization, installationId } = signedBy;
                if (path === '/app') {
                    return Response.json({ id: signedBy.id, slug: signedBy.slug, client_id: signedBy.clientId, owner: organization });
                }
                const installation = { id: installationId, app_id: signedBy.id, account: { type: 'Organization', ...organization },
                    permissions: { members: 'read' }, events: [], repository_selection: 'all', suspended_at: null };
                if (path === `/app/installations/${installationId}`) return Response.json(installation);
                if (path === `/app/installations/${installationId}/access_tokens`) {
                    return Response.json({ token: 'installation-token-' + signedBy.id, expires_at: new Date(Date.now() + 60_000).toISOString() });
                }
                if (path === `/repos/${organization.login}/app/installation` && github.repositoryInstalled) return Response.json(installation);
                if (path.toLowerCase() === `/orgs/${organization.login.toLowerCase()}/members`) return Response.json(directory.members);
                if (path.toLowerCase() === `/orgs/${organization.login.toLowerCase()}/teams`) return Response.json([]);
                const membership = /^\/orgs\/([^/]+)\/memberships\/([^/]+)$/u.exec(path);
                const person = Object.values(people).find(row => row.login === membership?.[2]);
                if (person?.role && membership?.[1] === organization.login) {
                    return Response.json({ state: 'active', role: person.role, user: { id: person.id, login: person.login } });
                }
                if (/^\/organizations\/\d+\/team\/\d+\/memberships\/[^/]+$/u.test(path)) return Response.json({ state: 'active', role: 'member' });
                return Response.json({ message: 'Not Found' }, { status: 404 });
            },
        });
        closers.push(() => broker.close());
        const originalFetch = globalThis.fetch;
        const brokerRequests: string[] = [];
        const brokerAvailability = { signInRead: true };
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== brokerOrigin) return originalFetch(input, init);
            brokerRequests.push(url.pathname);
            if (!brokerAvailability.signInRead && url.pathname === BROKER_ENTRIES_PATH_V1
                && JSON.parse(String(init?.body)).kind === 'signIn.read') {
                throw new TypeError('Private broker is unreachable', { cause: Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }) });
            }
            const answer = await broker.app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            return new Response(answer.body, { status: answer.statusCode, headers: { 'cache-control': String(answer.headers['cache-control'] ?? '') } });
        });

        const homePaths = new Set<string>([
            HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_JOBS_PATH_V1, GITHUB_HOME_APP_INSTALL_PATH_V1,
            ...Object.values(MANAGED_GITHUB_APP_ACTION_PATHS_V1), ...Object.values(MANAGED_IDENTITY_PROVIDER_ACTION_PATHS_V1),
        ]);
        /** Everything that reached the Home from the App, and everything it answered. */
        const homeMessages: string[] = [];
        /** A Home that names another App than the one the person sees. */
        const lies: { list?: (body: { registrations: Record<string, unknown>[] }) => unknown } = {};
        let loseAppUpdateReply = false;
        const connect = (accountId: string, credentials: { token: string }) =>
            restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId, credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
                const url = new URL(String(input));
                if (!homePaths.has(url.pathname)) return homes.request(input, init);
                const payload = init?.body == null ? undefined : String(init.body);
                const answer = await homeApi.inject({ method: 'POST', url: url.pathname + url.search,
                    headers: Object.fromEntries(new Headers(init?.headers)), payload });
                homeMessages.push(url.pathname + ' ' + (payload ?? '') + ' ' + answer.statusCode + ' ' + answer.body);
                if (loseAppUpdateReply && url.pathname === MANAGED_GITHUB_APP_ACTION_PATHS_V1['identity.githubApps.update']
                    && answer.statusCode === 200) {
                    loseAppUpdateReply = false;
                    throw new TypeError('Lost the response after the Home saved the App keys');
                }
                const body = lies.list && url.pathname === MANAGED_GITHUB_APP_ACTION_PATHS_V1['identity.githubApps.list']
                    ? JSON.stringify(lies.list(JSON.parse(answer.body))) : answer.body;
                return new Response(body, { status: answer.statusCode, headers: { 'content-type': 'application/json' } });
            },
        });
        let connection = await connect(accountId, credentials);
        closers.push(() => connection.dispose());
        const scope = { serverId: connection.serverId, accountId };
        const { createManagedGitHubAppsClient } = await import('../../../../../ui/sources/components/settings/home/githubApps/managedGitHubAppsClient');
        let githubApps = createManagedGitHubAppsClient(scope);
        const switchAdministrator = async (replacementId: string) => {
            const token = await createAccountTokenForTests(replacementId, { kind: 'account', authority: 'present_user', signIn: 'new' });
            await connection.dispose();
            await homes.addHome({ name: 'GitHub Home', serverUrl: homeOrigin, serverIdentityId: homeId,
                accountId: replacementId, credentials: { token }, accountEncryptionMode: 'plain' });
            connection = await connect(replacementId, { token });
            githubApps = createManagedGitHubAppsClient({ serverId: connection.serverId, accountId: replacementId });
        };

        const returnValueOf = async (attemptDigest: string) => {
            const rows = await db.repeatKey.findMany({ where: { value: { contains: attemptDigest } } });
            expect(rows).toHaveLength(1);
            return String(JSON.parse(rows[0]!.value).brokerSignIn.returnValue);
        };
        /** A browser opens the address the App gave it, and the Home sends it to GitHub. */
        const openBrowser = async (address: string) => {
            const start = new URL(address);
            expect(start.origin).toBe(homeOrigin);
            const launched = await homeApi.inject({ method: 'GET', url: start.pathname + start.search });
            expect(launched.statusCode, launched.body).toBe(303);
            expect((await homeApi.inject({ method: 'GET', url: start.pathname + start.search })).statusCode).not.toBe(303);
            const github = new URL(String(launched.headers.location));
            expect(github.origin + github.pathname).toBe('https://github.com/login/oauth/authorize');
            const cookies = launched.headers['set-cookie'];
            const setCookie = String(Array.isArray(cookies) ? cookies[0] : cookies);
            expect(setCookie).toMatch(/^__Host-happier-broker-oauth=.+; Path=\/; Secure; HttpOnly; SameSite=Lax/u);
            return { cookie: setCookie.split(';')[0]!, github, homePath: start.pathname, seen: [address, setCookie, github.href, launched.body] };
        };
        type Browser = Awaited<ReturnType<typeof openBrowser>>;
        /** GitHub sends the person back through the private service; the address then belongs to the browser that started. */
        const returnFromGitHub = async (browser: Browser, person: Person | 'cancelled') => {
            const app = apps.find(row => row.clientId === browser.github.searchParams.get('client_id'))!;
            const callback = new URL(browser.github.searchParams.get('redirect_uri')!);
            expect(callback.origin).toBe(brokerOrigin);
            if (person === 'cancelled') callback.searchParams.set('error', 'access_denied');
            else {
                const code = randomBytes(12).toString('hex');
                codes.set(code, { person, app: app.id, challenge: browser.github.searchParams.get('code_challenge')! });
                callback.searchParams.set('code', code);
            }
            callback.searchParams.set('state', browser.github.searchParams.get('state')!);
            const answer = await broker.app.inject({ method: 'GET', url: callback.pathname + callback.search });
            expect(answer.statusCode, answer.body).toBe(303);
            const back = new URL(String(answer.headers.location));
            expect(back.origin + back.pathname).toBe(homeOrigin + browser.homePath);
            expect([...back.searchParams.keys()]).toEqual(['attemptDigest']);
            const attemptDigest = back.searchParams.get('attemptDigest')!;
            const returnValue = await returnValueOf(attemptDigest);
            for (const seen of [...browser.seen, back.href, answer.body]) expect(seen).not.toContain(returnValue);
            for (const seen of browser.seen) {
                expect(seen).not.toContain(attemptDigest);
                expect(seen).not.toMatch(/attemptDigest|returnValue/u);
            }
            return back.pathname + back.search;
        };
        const land = async (path: string, browser: Browser) => {
            const answer = await homeApi.inject({ method: 'GET', url: path, headers: { cookie: browser.cookie } });
            expect(answer.statusCode, answer.body).toBe(302);
            return new URL(String(answer.headers.location));
        };
        /** Why there is nothing: the sign-in pages and the App's approval page name it differently. */
        const refusalOf = (page: URL) => page.searchParams.get('error') ?? page.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error);
        const restartHome = async () => {
            await homeApi.close();
            homeApi = createHomeApi();
        };
        /** Two browsers start; only the one GitHub returned to can finish, also after the Home restarted. */
        const finishInItsOwnBrowser = async (first: string, second: string, person: Person, refusal: string) => {
            const mine = await openBrowser(first);
            const other = await openBrowser(second);
            expect(mine.cookie).not.toBe(other.cookie);
            const path = await returnFromGitHub(mine, person);
            const otherPath = await returnFromGitHub(other, person);
            await restartHome();
            const before = brokerRequests.length;
            expect(refusalOf(await land(path, other))).toBe(refusal);
            expect(brokerRequests).toHaveLength(before);
            const landed = await land(path, mine);
            expect(refusalOf(await land(path, mine))).toBe(refusal);
            // The refused try didn't cost the second browser its own sign-in.
            return { landed, otherLanded: await land(otherPath, other) };
        };
        const listApps = async (owner: ManagedGitHubAppOwnerV1) => {
            const listed = await githubApps.execute('identity.githubApps.list', { owner });
            if (listed.kind !== 'succeeded') throw new Error('The App could not list the GitHub Apps: ' + JSON.stringify(listed));
            return listed.value;
        };
        const createManually = (owner: ManagedGitHubAppOwnerV1, app: ReturnType<typeof createGitHubApp>) =>
            githubApps.execute('identity.githubApps.create', { owner, githubHost: 'https://github.com', githubAppId: String(app.id),
                githubClientId: app.clientId, githubAppSlug: app.slug, secrets: app.keys });
        const verifyInstallation = async (owner: ManagedGitHubAppOwnerV1, registration: ManagedGitHubAppRegistrationV1,
            app: ReturnType<typeof createGitHubApp>, expectedInstallationRevision = 0) => {
            const started = await githubApps.execute('identity.githubApps.verifyInstallation', {
                owner, registrationId: registration.id, expectedRegistrationRevision: registration.revision, expectedInstallationRevision,
                githubInstallationId: String(app.installationId), githubOrganizationId: String(app.organization.id),
            });
            if (started.kind !== 'succeeded') throw new Error('The App could not start: ' + JSON.stringify(started));
            return started.value.authorizeUrl;
        };
        const readAccess = async (registrationId: string) => {
            const runtime = await readGitHubAppRegistrationRuntime(registrationId);
            if (runtime.status !== 'resolved') throw new Error(runtime.status);
            const { registration, secrets } = runtime.runtime;
            return { secrets, request: { githubHost: registration.githubHost, githubAppId: registration.githubAppId } };
        };
        /** The person presses Save in the form that shows this App. */
        const replaceKeys = async (registration: Pick<ManagedGitHubAppRegistrationV1, 'id' | 'owner' | 'githubHost' | 'githubAppId'>,
            secrets: Partial<ReturnType<typeof createAppKeys>>, shown: Partial<{ githubHost: string; githubAppId: string }> = {}) => {
            const { revision } = await db.gitHubAppRegistration.findUniqueOrThrow({ where: { id: registration.id } });
            const { owner, githubHost, githubAppId } = registration;
            return githubApps.execute('identity.githubApps.update', { owner, registrationId: registration.id, expectedRevision: revision,
                patch: { secrets } }, { shownApp: { githubHost, githubAppId, ...shown } });
        };
        /** Every entry the service holds or held for this App. */
        const entriesOf = async (registrationId: string) => (await storage.database.query<{ entry_digest: string; destination: string; sealed: boolean }>(
            `SELECT entry_digest, scope->>'destination' AS destination, envelope IS NOT NULL AS sealed FROM broker_credential_binding
                WHERE scope->'ref'->>'accountId' = $1 AND entry_digest IS NOT NULL ORDER BY entry_digest`, [registrationId])).rows;
        const expectNoKeys = async ({ keys }: Pick<ReturnType<typeof createGitHubApp>, 'keys'>) => {
            const { privateKey, clientSecret, webhookSecret } = keys;
            const stored = JSON.stringify([
                await Promise.all((await db.gitHubAppRegistration.findMany()).map(row => readAccess(row.id))),
                await db.repeatKey.findMany(), await db.homeSettings.findMany(),
            ], (_key, value) => typeof value === 'bigint' ? String(value) : value);
            for (const secret of [privateKey, JSON.stringify(privateKey).slice(1, -1), clientSecret, webhookSecret]) {
                expect(homeMessages.join('\n')).not.toContain(secret);
                expect(stored).not.toContain(secret);
            }
        };
        return {
            close, homeId, accountId, token, pin, scope, broker, github, githubApps, homeMessages, brokerRequests, brokerAvailability, listApps, createManually,
            verifyInstallation, readAccess, replaceKeys, entriesOf, lies, expectNoKeys, openBrowser, returnFromGitHub, land, finishInItsOwnBrowser,
            switchAdministrator, loseNextAppUpdateReply: () => { loseAppUpdateReply = true; },
            inject: (path: string, init?: RequestInit) => homeApi.inject({ method: init?.method === 'POST' ? 'POST' : 'GET', url: path,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: init?.body == null ? undefined : String(init.body) }),
        };
    } catch (error) {
        await close();
        throw error;
    }
}
type Journey = Awaited<ReturnType<typeof openGitHubJourney>>;

/** New keys end the old ones, and everything the Home was permitted goes on with them. */
async function expectKeysReplaced(journey: Journey, registration: ManagedGitHubAppRegistrationV1, app: ReturnType<typeof createGitHubApp>) {
    const { replaceKeys, entriesOf, github } = journey;
    const { state, securityRevision, lastVerifiedAt } = await db.gitHubAppRegistration.findUniqueOrThrow({ where: { id: registration.id } });
    expect(state).toBe('verified');
    const reference = (await journey.readAccess(registration.id)).secrets.broker!.reference;
    const before = await entriesOf(registration.id);
    expect(before).toEqual([{ entry_digest: reference.entryDigest, destination: 'https://github.com', sealed: true }]);
    const old = app.keys;
    const renewed = createAppKeys('renewed');
    app.acceptedKeys.push(renewed.privateKey);

    const refused = async (result: ReturnType<typeof replaceKeys>, code: string, calls: string[]) => {
        const from = github.calls.length;
        await expect(result).resolves.toMatchObject({ kind: 'failed', failure: { code } });
        expect(github.calls.slice(from)).toEqual(calls);
        expect((await journey.readAccess(registration.id)).secrets.broker!.reference).toEqual(reference);
        await expect(entriesOf(registration.id)).resolves.toEqual(expect.arrayContaining(before));
    };
    await refused(replaceKeys(registration, { privateKey: renewed.privateKey }), 'github_app_not_configured', []);
    await refused(replaceKeys(registration, renewed, { githubHost: 'https://other-github.test' }), 'revision_conflict', []);
    await refused(replaceKeys(registration, renewed, { githubAppId: '99' }), 'revision_conflict', []);
    // GitHub doesn't know this key, so the working one stays.
    await refused(replaceKeys(registration, createAppKeys('unknown')), 'github_app_mismatch', ['GET /app']);

    const replaced = await replaceKeys(registration, renewed);
    expect(replaced).toMatchObject({ kind: 'succeeded', value: { registration: {
        id: registration.id, state: 'verified', securityRevision: securityRevision + 1,
    } } });
    expect(await db.gitHubAppRegistration.findUniqueOrThrow({ where: { id: registration.id } }))
        .toMatchObject({ lastVerifiedAt, verificationHealth: { status: 'verified' } });
    const nextReference = (await journey.readAccess(registration.id)).secrets.broker!.reference;
    expect(nextReference.entryDigest).not.toBe(reference.entryDigest);
    const after = await entriesOf(registration.id);
    expect(after).not.toContainEqual(expect.objectContaining({ entry_digest: reference.entryDigest, sealed: true }));
    expect(after).toContainEqual({ entry_digest: nextReference.entryDigest, destination: 'https://github.com', sealed: true });
    journey.loseNextAppUpdateReply();
    await expect(replaceKeys(registration, renewed)).resolves.toMatchObject({ kind: 'failed' });
    const reopened = (await journey.listApps(registration.owner)).registrations.find(row => row.id === registration.id);
    expect(reopened).toMatchObject({ state: 'verified', securityRevision: securityRevision + 2 });
    const interruptedReference = (await journey.readAccess(registration.id)).secrets.broker!.reference;
    expect(interruptedReference.entryDigest).not.toBe(nextReference.entryDigest);
    await expect(replaceKeys(registration, renewed)).resolves.toMatchObject({
        kind: 'succeeded', value: { registration: { state: 'verified', securityRevision: securityRevision + 3 } },
    });
    const latestReference = (await journey.readAccess(registration.id)).secrets.broker!.reference;
    expect(latestReference.entryDigest).not.toBe(interruptedReference.entryDigest);
    const latest = await entriesOf(registration.id);
    expect(latest).not.toContainEqual(expect.objectContaining({ entry_digest: nextReference.entryDigest, sealed: true }));
    expect(latest).not.toContainEqual(expect.objectContaining({ entry_digest: interruptedReference.entryDigest, sealed: true }));
    expect(latest).toContainEqual({ entry_digest: latestReference.entryDigest, destination: 'https://github.com', sealed: true });
    // The administrator deletes the old key at GitHub.
    app.keys = renewed;
    app.acceptedKeys = [renewed.privateKey];
    github.usedKeys.length = 0;
    await journey.expectNoKeys({ keys: old });
    await journey.expectNoKeys({ keys: renewed });
}

const readsSince = (journey: Journey, from: number) => journey.brokerRequests.slice(from).filter(path => path === BROKER_JOBS_PATH_V1).length;

it('connects a Home GitHub App by hand and signs people in only in the browser that started', async () => {
    const app = createGitHubApp(71, 'Acme');
    const journey = await openGitHubJourney([app]);
    try {
        const created = await journey.createManually(homeOwner, app);
        expect(created, journey.homeMessages.join('\n')).toMatchObject({ kind: 'succeeded', value: { registration: {
            githubAppId: '71', githubOwnerLogin: 'Acme', state: 'draft',
            secretHealth: { privateKeyConfigured: true, clientSecretConfigured: true, webhookSecretConfigured: true },
        } } });
        if (created.kind !== 'succeeded') return;
        const { registration } = created.value;
        // GitHub returns to the private service, so the Home doesn't offer its own callback for this App.
        expect(registration.callbackUrl).toBeUndefined();
        await journey.expectNoKeys(app);
        await expect(journey.createManually(homeOwner, app)).resolves
            .toMatchObject({ kind: 'failed', failure: { code: 'github_app_already_registered' } });

        const verified = await journey.finishInItsOwnBrowser(
            await journey.verifyInstallation(homeOwner, registration, app),
            await journey.verifyInstallation(homeOwner, registration, app), 'admin', 'invalid_state');
        expect(verified.landed.searchParams.get('verified'), verified.landed.href).toBe('1');
        const { installations, registrations: [current] } = await journey.listApps(homeOwner);
        expect(installations).toMatchObject([{ githubInstallationId: String(app.installationId), githubOrganizationLogin: 'Acme', state: 'verified' }]);

        const { createManagedIdentityProviderClient } = await import('../../../../../ui/sources/components/settings/home/identity/managedIdentityProviderClient');
        const providers = createManagedIdentityProviderClient(journey.scope);
        const listed = await providers.execute('identity.providers.list', { owner: homeOwner });
        if (listed.kind !== 'succeeded') throw new Error('The App could not list sign-in providers: ' + JSON.stringify(listed));
        const [provider] = listed.value.items;
        if (!provider) throw new Error('Expected the sign-in the verified App offers');
        const enabled = await providers.execute('identity.providers.enable', { owner: homeOwner, id: provider.id,
            expectedRevision: provider.revision, expectedSecurityRevision: provider.securityRevision });
        expect(enabled).toMatchObject({ kind: 'succeeded', value: { enabled: true } });

        const { getAuthProvider } = await import('../../../../../ui/sources/auth/providers/registry');
        const { deriveAccountSigningPublicKey } = await import('../../../../../ui/sources/auth/flows/challenge');
        const { finalizeKeyedExternalOAuth } = await import('../../../../../ui/sources/auth/flows/finalizeKeyedExternalOAuth');
        const requestHome = async (path: string, init?: RequestInit) => {
            const answer = await journey.inject(path, init);
            return new Response(answer.body, { status: answer.statusCode, headers: { 'content-type': 'application/json' } });
        };
        const beginSignIn = async (secret = randomBytes(32)) => {
            const page = AuthEntryProjectionV1Schema.parse(await (await requestHome('/v1/auth/entry', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 1, scope: { kind: 'home' } }),
            })).json());
            const action = page.state === 'ready' ? page.actions.find(row => row.kind === 'authenticate' && row.methodId === provider.id
                && row.action === 'provision') : undefined;
            if (action?.kind !== 'authenticate') throw new Error('The sign-in page did not offer GitHub: ' + JSON.stringify(page));
            const proof = randomBytes(32).toString('base64url');
            const { url } = await getAuthProvider(action.methodId, action.presentation)!.getExternalAuthUrl({
                mode: 'keyed', publicKey: encodeBase64(deriveAccountSigningPublicKey(secret)),
                proofHash: createHash('sha256').update(proof).digest('hex'),
            }, { signIn: true, request: requestHome, target: { serverId: journey.scope.serverId, serverUrl: homeOrigin } });
            return { url, finish: async (landed: URL) => {
                const pending = landed.searchParams.get('pending');
                if (!pending) throw new Error('No sign-in continuation: ' + landed.href);
                const finalized = await finalizeKeyedExternalOAuth({ providerId: provider.id, pending: { pending, proof, username: 'github-user' },
                    secret, expectedAudience: { origin: homeOrigin, serverIdentityId: journey.homeId }, credentialKind: 'account',
                    bootstrapping: true, request: requestHome, ownsCustody: async () => true });
                return { status: finalized.status, body: await finalized.json() };
            } };
        };
        const identities = () => db.accountIdentity.findMany({ where: { provider: provider.id }, select: { providerUserId: true, providerLogin: true, token: true } });
        const memberAccountKey = randomBytes(32);
        const [mine, other] = [await beginSignIn(memberAccountKey), await beginSignIn()];
        const signedIn = await journey.finishInItsOwnBrowser(mine.url, other.url, 'member', 'invalid_state');
        const session = await mine.finish(signedIn.landed);
        expect(session, JSON.stringify(session.body.error)).toMatchObject({ status: 200, body: { success: true, accountCreated: true } });
        await expect(identities()).resolves.toEqual([{ providerUserId: '502', providerLogin: 'acme-member', token: null }]);
        const stranger = await beginSignIn();
        const strangerBrowser = await journey.openBrowser(stranger.url);
        const refused = await stranger.finish(await journey.land(await journey.returnFromGitHub(strangerBrowser, 'outsider'), strangerBrowser));
        expect(refused.status).not.toBe(200);
        await expect(identities()).resolves.toHaveLength(1);

        // The person approves the shared installation the same way.
        const opaqueRouteId = 'wh_route_' + randomBytes(16).toString('base64url');
        await inTx(tx => resolveSignedSharedWebhookRouteInTxV1(tx, { opaqueRouteId, contribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
            verifierKind: 'github_hmac_sha256_v1', initialSecret: app.keys.webhookSecret }));
        vi.stubEnv('HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID', registration.id);
        vi.stubEnv('HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID', opaqueRouteId);
        const { postToHome } = await import('../../../../../ui/sources/components/plugins/homeChannelApps/homeAppApproval');
        const install = async () => {
            const answer = GithubHomeAppInstallResultV1Schema.parse(await postToHome({ scope: journey.scope, isCurrent: () => true } as Parameters<typeof postToHome>[0],
                GITHUB_HOME_APP_INSTALL_PATH_V1, { repository: 'Acme/app',
                    targetMaterialization: { machineId: 'machine-1', materializationId: 'materialization-1', pluginId: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId } }));
            if (!('authorizeUrl' in answer)) throw new Error('Expected an approval');
            return answer.authorizeUrl;
        };
        const approved = await journey.finishInItsOwnBrowser(await install(), await install(), 'admin', 'installation_conflict');
        expect(JSON.parse(approved.landed.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation) ?? 'null'), approved.landed.href)
            .toMatchObject({ installationId: String(app.installationId), installationAuthorizationRef: expect.any(String) });
        const unavailableBrowser = await journey.openBrowser(await install());
        const unavailableReturn = await journey.returnFromGitHub(unavailableBrowser, 'admin');
        journey.brokerAvailability.signInRead = false;
        const unavailable = await journey.land(unavailableReturn, unavailableBrowser);
        journey.brokerAvailability.signInRead = true;
        expect(unavailable.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)).toBeNull();
        await expect(db.pluginWebhookEndpoint.count()).resolves.toBe(0);
        expect.soft(unavailable.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error))
            .toBe('github_administrator_evidence_unavailable');

        const memberBrowser = await journey.openBrowser(await install());
        expect((await journey.land(await journey.returnFromGitHub(memberBrowser, 'member'), memberBrowser)).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error))
            .toBe('github_administrator_mismatch');
        const cancelled = await journey.openBrowser(await install());
        expect((await journey.land(await journey.returnFromGitHub(cancelled, 'cancelled'), cancelled)).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.error))
            .toBe('access_denied');
        // Someone who still has to install the App goes to GitHub and returns as the person already proved.
        journey.github.repositoryInstalled = false;
        const installer = await journey.openBrowser(await install());
        const toGitHub = await journey.land(await journey.returnFromGitHub(installer, 'admin'), installer);
        expect(toGitHub.origin + toGitHub.pathname).toBe(`https://github.com/apps/${app.slug}/installations/new`);
        journey.github.repositoryInstalled = true;
        const back = new URL('/v1/plugins/webhooks/github/callback', homeOrigin);
        back.searchParams.set('state', toGitHub.searchParams.get('state')!);
        expect((await journey.land(back.pathname + back.search, installer)).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)).toBeTruthy();

        const { registrations: [beforeRotation], installations: [installed] } = await journey.listApps(homeOwner);
        const inFlightBrowser = await journey.openBrowser(await journey.verifyInstallation(homeOwner, beforeRotation!, app, installed!.revision));
        const inFlightReturn = await journey.returnFromGitHub(inFlightBrowser, 'admin');
        await expectKeysReplaced(journey, registration, app);
        const next = await journey.readAccess(registration.id);

        const observe = async (count: number) => {
            const from = journey.brokerRequests.length;
            const observed = await readGitHubTeamMembershipObservation({
                ...next.request, broker: next.secrets.broker!.reference, networkPolicy: {} as never,
                githubInstallationId: BigInt(app.installationId), githubOrganizationId: BigInt(app.organization.id),
                githubUserLogin: 'acme-member', githubTeamIds: Array.from({ length: count }, (_, index) => String(index + 1)),
            });
            expect(observed).toMatchObject({ status: 'complete' });
            return readsSince(journey, from);
        };
        expect([await observe(2), await observe(20)]).toEqual([1, 1]);
        expect((await journey.land(inFlightReturn, inFlightBrowser)).searchParams.get('verified')).toBeNull();
        const newSignIn = await beginSignIn(memberAccountKey);
        const newBrowser = await journey.openBrowser(newSignIn.url);
        const signedInWithReplacement = await newSignIn.finish(await journey.land(await journey.returnFromGitHub(newBrowser, 'member'), newBrowser));
        expect(signedInWithReplacement).toMatchObject({ status: 200, body: { success: true } });
        const reopened = await journey.listApps(homeOwner);
        expect(reopened.installations).toMatchObject([{ id: installed!.id, revision: installed!.revision, state: 'verified' }]);
        const [renewedApp] = reopened.registrations;
        expect(renewedApp).toMatchObject({ state: 'verified' });
        if (!renewedApp?.broker) throw new Error('Expected the credential service reference');

        const saveUnchangedReference = (expectedRevision: number) => journey.githubApps.execute('identity.githubApps.update', {
            owner: homeOwner, registrationId: renewedApp.id, expectedRevision,
            patch: { secrets: { broker: renewedApp.broker! } },
        });
        await expect(saveUnchangedReference(beforeRotation!.revision)).resolves
            .toMatchObject({ kind: 'failed', failure: { code: 'github_app_revision_conflict' } });
        const savedWithoutReplacement = await saveUnchangedReference(renewedApp.revision);
        expect(savedWithoutReplacement).toMatchObject({ kind: 'succeeded', value: { registration: { state: 'draft' } } });
        if (savedWithoutReplacement.kind !== 'succeeded') return;

        const reverify = await journey.openBrowser(await journey.verifyInstallation(
            homeOwner, savedWithoutReplacement.value.registration, app, installed!.revision));
        expect((await journey.land(await journey.returnFromGitHub(reverify, 'admin'), reverify)).searchParams.get('verified')).toBe('1');
        // A verification saved by an earlier Home has no record of the entry it previously observed.
        await db.gitHubAppRegistration.update({
            where: { id: renewedApp.id }, data: { verificationHealth: { v: 1, status: 'verified' } },
        });
        await expect(journey.replaceKeys(renewedApp, app.keys)).resolves
            .toMatchObject({ kind: 'succeeded', value: { registration: { state: 'draft' } } });
    } finally {
        await journey.close();
    }
}, 240_000);

it('creates a Team GitHub App from a manifest and keeps it apart from another Team', async () => {
    const [app, otherApp] = [createGitHubApp(72, 'Acme'), createGitHubApp(73, 'Globex')];
    const journey = await openGitHubJourney([app, otherApp]);
    try {
        const createTeam = async (name: string) => (await db.team.create({ data: {
            name, memberships: { create: { accountId: journey.accountId, role: 'owner' } },
        } })).id;
        const teamId = await createTeam('Acme Team');
        const owner: ManagedGitHubAppOwnerV1 = { kind: 'team', teamId };
        const otherOwner: ManagedGitHubAppOwnerV1 = { kind: 'team', teamId: await createTeam('Globex Team') };

        const { startGitHubAppBrokerManifest } = await import('../../../../../ui/sources/sync/ops/github/githubBrokerAdministration');
        const attempt = await startGitHubAppBrokerManifest({ scope: journey.scope, owner, appName: 'Acme App',
            githubOwner: { kind: 'organization', login: 'Acme' } });
        if (!attempt) throw new Error('Expected the private service to start the manifest');
        const submit = new URL(attempt.submitUrl);
        expect(submit.origin + submit.pathname).toBe('https://github.com/organizations/Acme/settings/apps/new');
        const manifest = JSON.parse(attempt.manifest);
        expect(new URL(manifest.redirect_url).origin).toBe(brokerOrigin);
        const setup = new URL(manifest.setup_url);
        expect(setup.origin + setup.pathname).toBe(homeOrigin + '/v1/identity/github-apps/manifest-setup/complete');
        const callback = new URL(manifest.redirect_url);
        callback.searchParams.set('state', submit.searchParams.get('state')!);
        callback.searchParams.set('code', 'created-72');
        const answer = await journey.broker.app.inject({ method: 'GET', url: callback.pathname + callback.search });
        expect(answer.statusCode, answer.body).toBe(303);
        const returned = String(answer.headers.location);
        expect(returned.startsWith(attempt.returnUrl)).toBe(true);
        const created = await journey.githubApps.execute('identity.githubApps.create', await attempt.complete(returned));
        expect(created, journey.homeMessages.at(-1)).toMatchObject({ kind: 'succeeded', value: { registration: {
            githubAppId: '72', githubAppSlug: app.slug, githubOwnerLogin: 'Acme', secretHealth: { webhookSecretConfigured: true },
        } } });
        if (created.kind !== 'succeeded') return;
        const { registration } = created.value;
        expect(registration.id).toBe(setup.searchParams.get('registration_id'));
        await expect(attempt.complete(returned)).rejects.toMatchObject({ errorCode: 'connected_account_oauth_completion_invalid' });
        await journey.expectNoKeys(app);

        // GitHub returns the administrator here once the App is installed; the proof then runs through the private service.
        setup.searchParams.set('installation_id', String(app.installationId));
        setup.searchParams.set('setup_action', 'install');
        const proof = await journey.inject(setup.pathname + setup.search);
        expect(proof.statusCode, proof.body).toBe(302);
        const browser = await journey.openBrowser(String(proof.headers.location));
        const verified = await journey.land(await journey.returnFromGitHub(browser, 'admin'), browser);
        expect(verified.searchParams.get('verified'), verified.href).toBe('1');

        const other = await journey.createManually(otherOwner, otherApp);
        if (other.kind !== 'succeeded') throw new Error('The other Team could not connect: ' + JSON.stringify(other));
        const { secrets } = await journey.readAccess(registration.id);
        // Another Team can't adopt this Team's permission, and its App can't prove this Team's installation.
        await expect(journey.githubApps.execute('identity.githubApps.create', { owner: otherOwner, githubHost: 'https://github.com',
            githubAppId: '72', githubClientId: app.clientId, secrets: { broker: secrets.broker!.reference } })).resolves
            .toMatchObject({ kind: 'failed', failure: { code: 'github_app_mismatch' } });
        const wrongInstallation = await journey.openBrowser(await journey.verifyInstallation(otherOwner, other.value.registration,
            { ...otherApp, installationId: app.installationId, organization: app.organization }));
        const wrong = await journey.land(await journey.returnFromGitHub(wrongInstallation, 'admin'), wrongInstallation);
        expect(wrong.searchParams.get('verified')).toBeNull();
        expect((await journey.listApps(otherOwner)).installations).toEqual([]);
        expect((await journey.listApps(owner)).installations).toMatchObject([{ githubOrganizationLogin: 'Acme' }]);

        const installation = await db.gitHubAppInstallation.findFirstOrThrow({ where: { registrationId: registration.id } });
        const source = await db.teamDirectorySource.create({ data: {
            teamId, kind: 'github_organization', state: 'initializing', displayName: 'Acme', externalSourceKey: `github:${teamId}`,
            bindingConfig: { v: 1, kind: 'github_organization', githubOrganizationLogin: 'Acme' }, githubAppInstallationId: installation.id,
            manualSyncRequestedAt: new Date(),
        } });
        const sync = async (count: number) => {
            journey.github.directory.members = Array.from({ length: count }, (_, index) => ({ id: 900 + index, login: 'person-' + index }));
            await db.teamDirectorySource.update({ where: { id: source.id }, data: { manualSyncRequestedAt: new Date(), retryNotBefore: null } });
            const from = journey.brokerRequests.length;
            const result = await runEnterpriseIdentitySyncWorkerPass();
            const { lastErrorCode } = await db.teamDirectorySource.findUniqueOrThrow({ where: { id: source.id } });
            expect({ result, lastErrorCode }).toEqual({ result: { status: 'completed', sourceId: source.id }, lastErrorCode: null });
            expect(await db.teamProvisionedIdentity.count({ where: { directorySourceId: source.id, state: 'active' } })).toBe(count);
            return readsSince(journey, from);
        };
        const few = await sync(2);
        expect(await sync(20)).toBe(few);

        const successor = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'member' } });
        await db.teamMembership.create({ data: { teamId, accountId: successor.id, role: 'admin' } });
        await db.teamMembership.deleteMany({ where: { teamId, accountId: journey.accountId } });
        await db.account.update({ where: { id: journey.accountId }, data: { homeRole: 'member' } });
        const before = await journey.readAccess(registration.id);
        const entries = await journey.entriesOf(registration.id);
        await expect(journey.replaceKeys(registration, createAppKeys('former'))).resolves.toMatchObject({ kind: 'failed' });
        await expect(journey.readAccess(registration.id)).resolves.toEqual(before);
        await expect(journey.entriesOf(registration.id)).resolves.toEqual(entries);
        await journey.switchAdministrator(successor.id);
        await expectKeysReplaced(journey, registration, app);
        const reopened = await journey.listApps(owner);
        expect(reopened.registrations).toMatchObject([{ state: 'verified' }]);
        expect(reopened.installations).toMatchObject([{ id: installation.id, revision: installation.revision }]);
        expect(await sync(2)).toBe(few);

    } finally {
        await journey.close();
    }
}, 240_000);

it('moves keys the Home held to the GitHub address the person saw', async () => {
    const app = createGitHubApp(74, 'Acme');
    const journey = await openGitHubJourney([app]);
    try {
        const held = await createGitHubAppRegistration({ actorAccountId: journey.accountId, owner: homeOwner, input: {
            githubHost: 'https://github.com', githubAppId: BigInt(app.id), githubClientId: app.clientId, githubAppSlug: app.slug,
            secrets: { v: 1, ...app.keys } } });
        if (held.status !== 'created') throw new Error(held.status);
        const [registration] = (await journey.listApps(homeOwner)).registrations;
        expect(registration).not.toHaveProperty('broker');
        const renewed = createAppKeys('moved');
        app.acceptedKeys.push(renewed.privateKey);
        app.keys = renewed;
        journey.lies.list = body => ({ ...body, registrations: body.registrations.map(row => ({
            ...row, githubHost: 'https://other-github.test', githubAppId: '99' })) });
        const moved = await journey.replaceKeys(registration!, renewed);
        expect(moved).toMatchObject({ kind: 'succeeded', value: { registration: { state: 'draft' } } });
        const { secrets } = await journey.readAccess(registration!.id);
        await expect(journey.entriesOf(registration!.id)).resolves.toEqual([
            { entry_digest: secrets.broker!.reference.entryDigest, destination: 'https://github.com', sealed: true }]);
        await journey.expectNoKeys(app);
    } finally {
        await journey.close();
    }
}, 240_000);

it('sends no key to a Home that reports another ID at the pinned address', async () => {
    const app = createGitHubApp(75, 'Acme');
    const journey = await openGitHubJourney([app]);
    try {
        const created = await journey.createManually(homeOwner, app);
        if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
        const { registration } = created.value;
        const config = await import('../../../../../ui/sources/sync/runtime/appConfig');
        vi.mocked(config.loadAppConfig).mockReturnValue({ happierCloudBrokerPin: { ...journey.pin, homeId: 'another-home' } });
        const requests = journey.brokerRequests.length;
        const messages = journey.homeMessages.length;
        const refusal = { kind: 'failed', failure: { code: 'broker_signer_unavailable' } };
        await expect(journey.createManually(homeOwner, app)).resolves.toMatchObject(refusal);
        await expect(journey.replaceKeys(registration, createAppKeys('unbound'))).resolves.toMatchObject(refusal);
        const { startGitHubAppBrokerManifest } = await import('../../../../../ui/sources/sync/ops/github/githubBrokerAdministration');
        await expect(startGitHubAppBrokerManifest({ scope: journey.scope, owner: homeOwner, appName: 'Acme App', githubOwner: { kind: 'account' } }))
            .rejects.toMatchObject({ errorCode: 'broker_signer_unavailable' });
        expect(journey.homeMessages).toHaveLength(messages);
        expect(journey.brokerRequests).toHaveLength(requests);
    } finally {
        await journey.close();
    }
}, 240_000);
