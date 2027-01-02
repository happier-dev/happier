import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { createHmac, createHash, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, verify } from 'node:crypto';

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { normalizePluginReleaseFactsV1, readDeclaredPackageAssetsV1 } from '@happier-dev/protocol';
import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { DeploymentEnvironmentCreateResultV1Schema, DeploymentEnvironmentGetResultV1Schema, DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_LOGS_READ_ACTION_ID_V1, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { deriveDeploymentTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { DeploymentTargetLinkProviderContentV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { normalizeScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { GithubHomeAppInstallationV1Schema, PluginWebhookActionHttpPathsV1, PluginWebhookEndpointEnsureResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { prepareCurrentE2eePrivateLabelForAccount } from '@/testkit/privateLabelFixture';
import { teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { registerTeamMemberRoutes } from '@/app/teams/memberships/registerTeamMemberRoutes';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerPluginWebhookEndpointRoutes } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes';
import { registerPluginWebhookIngressRoute } from '@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute';
import { authorizeSharedInstallationV1 } from '@/app/plugins/webhooks/sharedInstallationAuthorization';
import { startDeploymentWorker } from '@/app/workers/deploymentWorker';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';

import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { BROKER_WITHDRAW_PERMISSION_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    MANAGED_GITHUB_APP_ACTION_PATHS_V1, type ManagedGitHubAppOwnerV1, type ManagedGitHubAppRegistrationV1,
} from '@happier-dev/protocol/identity/githubApps';
import { MANAGED_IDENTITY_PROVIDER_ACTION_PATHS_V1 } from '@happier-dev/protocol/identity/providers';
import {
    GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, GITHUB_HOME_APP_INSTALL_PATH_V1, HOME_CHANNEL_APP_RETURN_PARAMS_V1,
} from '@happier-dev/protocol/plugins/contributions/webhooks';
import { PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { GithubHomeAppInstallResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { expect, it, vi } from 'vitest';

import { registerAuthEntryRoute } from '@/app/api/routes/auth/registerAuthEntryRoute';
import { registerKeyChallengeAuthRoute } from '@/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { connectOAuthExternalRoutes } from '@/app/api/routes/connect/connectRoutes.oauthExternal';
import {
    HOME_HOSTED_REPOSITORY_WEBHOOK_STAGE_PATH_V1, HOME_HOSTED_REPOSITORY_WEBHOOK_REGISTER_PATH_V1, HOME_HOSTED_REPOSITORY_WEBHOOK_RETIRE_PATH_V1,
} from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE, GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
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
import { disableDeploymentEnvironmentAutomationsInTx } from '@/app/automations/automationDeploymentEnvironment';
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

async function openGitHubJourney(apps: ReturnType<typeof createGitHubApp>[], deploymentRequests?: unknown[],
    accountMode: 'plain' | 'e2ee' = 'plain', forge: 'shared' | 'github' | 'gitlab' | 'gitlab-token' = 'shared') {
    const hook = { url: '', secret: '', removed: false, refuseRemoval: false, removalAttempts: 0 };
    const submitToken = randomBytes(32).toString('base64url');
    const home = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'broker-github-app-', env: {
        HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
        HAPPIER_WEBAPP_URL: appOrigin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        HAPPIER_FEATURE_PROJECTS_DEPLOYMENTS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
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
        if (deploymentRequests) {
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
            registerAutomationV3Routes(app);
            registerPluginWebhookEndpointRoutes(app, undefined, process.env, { authorizeSharedInstallation: authorizeSharedInstallationV1 });
            registerPluginWebhookIngressRoute(app);
            registerDeploymentRoutes(app);
            registerTeamCredentialResourceRoutes(app);
            registerTeamMemberRoutes(app);
            projectSourceRoutes(app);
            artifactsRoutes(app);
            accountRoutes(app);
            kvRoutes(app);
            featuresRoutes(app);
            machinesRoutes(app);
            registerExternalActionRoutes(app);
            registerAutomationActionIndexRoutes(app);
        }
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
        const recoverySecret = accountMode === 'e2ee' ? randomBytes(32) : undefined;
        const { createSignedAccountContentBinding, enrollE2eeFixtureAccount } = await import('@/testkit/accountEncryption');
        const { default: nacl } = await import('tweetnacl');
        const contentPublicKey = recoverySecret ? await (await import('../../../../../ui/sources/sync/encryption/encryption')).deriveContentPublicKey(recoverySecret) : undefined;
        const { id: accountId } = await db.account.create({ data: { encryptionMode: accountMode, homeRole: 'owner',
            ...(recoverySecret ? createSignedAccountContentBinding(contentPublicKey, nacl.sign.keyPair.fromSeed(recoverySecret)) : {}) } });
        if (recoverySecret) await enrollE2eeFixtureAccount(accountId, recoverySecret);
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const credentials = { token, ...(recoverySecret ? { secret: encodeBase64(recoverySecret, 'base64url') } : {}) };
        await homes.addHome({ name: 'GitHub Home', serverUrl: homeOrigin, serverIdentityId: homeId,
            accountId, credentials, accountEncryptionMode: accountMode });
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
        const providerVariables: unknown[] = [];
        let servingDeploymentId: string | undefined;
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
                if (forge === 'github' && url.origin === 'https://api.github.com' && authorization === 'fixture-forge-pat') {
                    if (path === '/repositories/123') return Response.json({ id: 123, name: 'app', full_name: 'Acme/app', owner: { login: 'Acme' } });
                    if (path === '/repos/Acme/app/hooks' && method === 'POST') {
                        const { config } = JSON.parse(text);
                        hook.url = config.url;
                        hook.secret = config.secret;
                        return Response.json({ id: 91 }, { status: 201 });
                    }
                    if (path === '/repos/Acme/app/hooks/91' && method === 'DELETE') {
                        hook.removed = true;
                        return new Response(null, { status: 204 });
                    }
                }
                if (forge.startsWith('gitlab') && url.origin === 'https://gitlab.com' && authorization === 'fixture-forge-pat') {
                    if (path === '/api/v4/version') return Response.json({ version: forge === 'gitlab-token' ? '18.11.0' : '19.1.0' });
                    if (path === '/api/v4/projects/123/hooks' && method === 'POST') {
                        const input = JSON.parse(text);
                        hook.url = input.url;
                        hook.secret = forge === 'gitlab-token' ? input.token : input.signing_token;
                        return Response.json({ id: 91 }, { status: 201 });
                    }
                    if (path === '/api/v4/projects/123/hooks/91' && method === 'GET') return Response.json({ id: 91, signing_token_present: true });
                    if (path === '/api/v4/projects/123/hooks/91' && method === 'DELETE') {
                        hook.removalAttempts++;
                        if (hook.refuseRemoval) return new Response(null, { status: 403 });
                        hook.removed = true;
                        return new Response(null, { status: 204 });
                    }
                }
                if (url.origin === 'https://api.vercel.com' && deploymentRequests) {
                    if (path === '/v13/deployments' && method === 'POST') {
                        const deployment = JSON.parse(text);
                        expect(authorization).toBe(['8'.repeat(40), '9'.repeat(40)].includes(deployment.gitSource.sha)
                            ? 'vercel-fixture-replacement-token' : 'vercel-fixture-token');
                        deploymentRequests.push(deployment);
                        servingDeploymentId = 'dpl_exact_' + deploymentRequests.length;
                        return Response.json({ id: servingDeploymentId, projectId: deployment.project, name: 'fixture', target: 'production',
                            readyState: 'READY', aliasAssigned: true, alias: ['fixture.vercel.app'], url: 'fixture-deployment.vercel.app' });
                    }
                    if (path === '/v3/deployments/' + servingDeploymentId + '/events') {
                        return Response.json([{ type: 'stdout', text: 'Team push build output: ' + authorization }]);
                    }
                    if (path === '/v10/projects/prj_exact/env') {
                        if (method === 'GET') return Response.json({ envs: providerVariables });
                        const input = JSON.parse(text);
                        const variables = Array.isArray(input) ? input : [input];
                        const created = variables.map(variable => ({ ...variable, id: variable.key, updatedAt: 1 }));
                        providerVariables.push(...created);
                        return Response.json({ created, failed: [] });
                    }
                    if (path === '/v9/projects/prj_exact' || path === '/v9/projects/prj_other') return Response.json({
                        id: path.endsWith('prj_exact') ? 'prj_exact' : 'prj_other', accountId: 'team_exact',
                        name: 'fixture', link: forge.startsWith('gitlab')
                            ? { type: 'gitlab', projectNamespace: 'Acme', projectName: 'app', projectId: 123, productionBranch: 'main' }
                            : { type: 'github', org: 'Acme', repo: 'app', repoId: 123, productionBranch: 'main' },
                        ...(servingDeploymentId ? { targets: { production: { id: servingDeploymentId, aliasAssigned: true } } } : {}) });
                    if (path === '/v1/integrations/search-repo') return Response.json({ repos: [
                        { id: 123, provider: 'github', namespace: 'Acme', slug: 'app' },
                    ] });
                    throw new Error('Unexpected Vercel request: ' + method + ' ' + path);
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
        const brokerAvailability = { signInRead: true, permissionWithdrawal: true };
        let beforeNextWebhookResponse: (() => Promise<void>) | undefined;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== brokerOrigin) return originalFetch(input, init);
            brokerRequests.push(url.pathname);
            if (!brokerAvailability.permissionWithdrawal && url.pathname === BROKER_WITHDRAW_PERMISSION_PATH_V1) {
                return Response.json({ error: 'broker_operation_unavailable' }, { status: 503 });
            }
            if (!brokerAvailability.signInRead && url.pathname === BROKER_ENTRIES_PATH_V1
                && JSON.parse(String(init?.body)).kind === 'signIn.read') {
                throw new TypeError('Private broker is unreachable', { cause: Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }) });
            }
            const answer = await broker.app.inject({ method: 'POST', url: url.pathname,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
            if (url.pathname === PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 && beforeNextWebhookResponse && answer.json().hostedPush?.length) {
                const beforeResponse = beforeNextWebhookResponse;
                beforeNextWebhookResponse = undefined;
                await beforeResponse();
            }
            return new Response(answer.body, { status: answer.statusCode, headers: { 'cache-control': String(answer.headers['cache-control'] ?? '') } });
        });

        const homePaths = new Set<string>([
            HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, HOME_BROKER_JOBS_PATH_V1, GITHUB_HOME_APP_INSTALL_PATH_V1,
            HOME_HOSTED_REPOSITORY_WEBHOOK_STAGE_PATH_V1, HOME_HOSTED_REPOSITORY_WEBHOOK_REGISTER_PATH_V1, HOME_HOSTED_REPOSITORY_WEBHOOK_RETIRE_PATH_V1,
            HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
            ...Object.values(MANAGED_GITHUB_APP_ACTION_PATHS_V1), ...Object.values(MANAGED_IDENTITY_PROVIDER_ACTION_PATHS_V1),
        ]);
        /** Everything that reached the Home from the App, and everything it answered. */
        const homeMessages: string[] = [];
        const homeStatuses: Array<{ path: string; status: number }> = [];
        /** A Home that names another App than the one the person sees. */
        const lies: { list?: (body: { registrations: Record<string, unknown>[] }) => unknown } = {};
        let loseAppUpdateReply = false;
        const connect = (accountId: string, credentials: { token: string; secret?: string }) =>
            restoreServerAccountForTest({ serverUrl: homeOrigin, serverIdentityId: homeId, accountId, credentials,
            configureSocket: configureConnectedServerSocketBoundary, request: async (input, init) => {
                const url = new URL(String(input));
                if (!homePaths.has(url.pathname) && (!deploymentRequests
                    || !/^\/(?:v4\/connect\/qualified|v2\/teams|v3\/automations|v1\/(?:deployments|artifacts|machines|features|actions|projects|teams|kv|plugins\/webhooks|broker\/permissions|account\/(?:saved-secrets|encryption|private-labels)))(?:\/|$)/u.test(url.pathname)))
                    return homes.request(input, init);
                const payload = init?.body == null ? undefined : String(init.body);
                const method = (init?.method ?? 'GET') as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
                const answer = await homeApi.inject({ method, url: url.pathname + url.search,
                    headers: Object.fromEntries(new Headers(init?.headers)), payload });
                homeStatuses.push({ path: url.pathname, status: answer.statusCode });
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
            const replacementCredentials = replacementId === accountId ? { ...credentials, token } : { token };
            await homes.addHome({ name: 'GitHub Home', serverUrl: homeOrigin, serverIdentityId: homeId,
                accountId: replacementId, credentials: replacementCredentials,
                accountEncryptionMode: replacementId === accountId ? accountMode : 'plain' });
            connection = await connect(replacementId, replacementCredentials);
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
            close, hook, homeId, accountId, token, pin, scope, broker, github, githubApps, homeMessages, homeStatuses, brokerRequests, brokerAvailability, listApps, createManually,
            verifyInstallation, readAccess, replaceKeys, entriesOf, lies, expectNoKeys, openBrowser, returnFromGitHub, land, finishInItsOwnBrowser,
            beforeNextAdmittedWebhookResponse(callback: () => Promise<void>) { beforeNextWebhookResponse = callback; },
            switchAdministrator, loseNextAppUpdateReply: () => { loseAppUpdateReply = true; },
            async signInOnSecondDevice() {
                await connection.dispose();
                vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
                const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
                connection = await connect(accountId, { ...credentials, token });
                return connection.serverId;
            },
            inject: (path: string, init?: RequestInit) => homeApi.inject({ method: init?.method === 'PATCH' ? 'PATCH' : init?.method === 'POST' ? 'POST' : 'GET', url: path,
                headers: Object.fromEntries(new Headers(init?.headers)), payload: init?.body == null ? undefined : String(init.body) }),
        };
    } catch (error) {
        await close();
        throw error;
    }
}
type Journey = Awaited<ReturnType<typeof openGitHubJourney>>;

/** New keys end the old ones, and everything the Home was permitted goes on with them. */
async function expectKeysReplaced(journey: Journey, registration: ManagedGitHubAppRegistrationV1, app: ReturnType<typeof createGitHubApp>, differentCustodian = false) {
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

    const unselectedEntries = new Set((await entriesOf(registration.id))
        .filter(entry => entry.entry_digest !== reference.entryDigest)
        .map(entry => entry.entry_digest));
    const replaced = await replaceKeys(registration, renewed);
    expect(replaced).toMatchObject({ kind: 'succeeded', value: { registration: {
        id: registration.id, state: 'verified', securityRevision: securityRevision + 1,
    } } });
    expect(await db.gitHubAppRegistration.findUniqueOrThrow({ where: { id: registration.id } }))
        .toMatchObject({ lastVerifiedAt, verificationHealth: { status: 'verified' } });
    const nextReference = (await journey.readAccess(registration.id)).secrets.broker!.reference;
    if (differentCustodian) expect(nextReference.entryDigest).not.toBe(reference.entryDigest);
    else expect(nextReference).toEqual(reference);
    const activeEntries = async () => (await entriesOf(registration.id))
        .filter(entry => entry.sealed && !unselectedEntries.has(entry.entry_digest));
    const after = await activeEntries();
    expect(after).toEqual([{ entry_digest: expect.any(String), destination: 'https://github.com', sealed: true }]);
    expect(after[0]?.entry_digest).not.toBe(reference.entryDigest);
    if (differentCustodian) expect(after[0]?.entry_digest).toBe(nextReference.entryDigest);
    journey.loseNextAppUpdateReply();
    await expect(replaceKeys(registration, renewed)).resolves.toMatchObject({ kind: 'failed' });
    const reopened = (await journey.listApps(registration.owner)).registrations.find(row => row.id === registration.id);
    expect(reopened).toMatchObject({ state: 'verified', securityRevision: securityRevision + 2 });
    const interruptedReference = (await journey.readAccess(registration.id)).secrets.broker!.reference;
    expect(interruptedReference).toEqual(nextReference);
    const interrupted = await activeEntries();
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0]?.entry_digest).not.toBe(after[0]?.entry_digest);
    await expect(replaceKeys(registration, renewed)).resolves.toMatchObject({
        kind: 'succeeded', value: { registration: { state: 'verified', securityRevision: securityRevision + 3 } },
    });
    const latestReference = (await journey.readAccess(registration.id)).secrets.broker!.reference;
    expect(latestReference).toEqual(nextReference);
    const latest = await activeEntries();
    expect(latest).toHaveLength(1);
    expect([after[0]?.entry_digest, interrupted[0]?.entry_digest]).not.toContain(latest[0]?.entry_digest);
    // The administrator deletes the old key at GitHub.
    app.keys = renewed;
    app.acceptedKeys = [renewed.privateKey];
    github.usedKeys.length = 0;
    await journey.expectNoKeys({ keys: old });
    await journey.expectNoKeys({ keys: renewed });
}

const readsSince = (journey: Journey, from: number) => journey.brokerRequests.slice(from).filter(path => path === BROKER_JOBS_PATH_V1).length;

async function seedOfflineGitHubWatcher(journey: Journey) {
    const normalizedManifest = readIndexedBundledDeclarationManifest(resolve(dirname(fileURLToPath(import.meta.url)),
        '../../../../../..', 'apps/cli/assets/bundled-plugin-manifests/scm-github.json'));
    const machineId = randomUUID();
    const materializationId = randomUUID();
    const account = { id: journey.accountId };
    const pluginId = String(normalizedManifest.id);
    const version = String(normalizedManifest.version);
    const release = normalizePluginReleaseFactsV1({
        ref: { pluginId, version },
        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"b".repeat(64)}`,
            resources: (readDeclaredPackageAssetsV1(normalizedManifest) ?? []).map((asset) => ({
                ...asset,
                byteSize: 1,
                digestSha256: `sha256:${"c".repeat(64)}`,
            })),
        },
        normalizedManifest,
        collectionContracts: [],
        uiSlots: [],
    });
    await db.machine.create({
        data: {
            id: machineId,
            accountId: account.id,
            metadata: "{}",
            installationId: randomUUID(),
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        },
    });
    await db.accountPluginIntent.create({
        data: {
            accountId: account.id,
            pluginId,
            desiredVersion: version,
            enabled: true,
            writableCollections: [],
        },
    });
    await db.accountPluginRelease.create({
        data: {
            accountId: account.id,
            pluginId,
            version,
            archiveDigestSha256: release.archiveDigestSha256,
            normalizedManifest: release.normalizedManifest,
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: release.packageAssetArchive,
        },
    });
    await db.pluginMachineMaterialization.create({
        data: {
            accountId: account.id,
            serverIdentityId: journey.homeId,
            machineId,
            materializationId: materializationId,
            pluginId,
            version,
            sourceClass: "registryPackage",
            portableRelease: true,
            archiveDigestSha256: release.archiveDigestSha256,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted",
            observedAt: new Date("2026-08-22T00:00:00.000Z"),
        },
    });
    return { machineId, materializationId, pluginId };
}
it.each([
    ['plain', 'shared', 'personal', null], ['e2ee', 'shared', 'personal', null], ['plain', 'github', 'personal', null], ['e2ee', 'github', 'personal', null],
    ['plain', 'gitlab', 'personal', null], ['e2ee', 'gitlab', 'personal', null], ['e2ee', 'gitlab-token', 'personal', null],
    ['plain', 'github', 'team', null],
    ['e2ee', 'github', 'team', null],
    ['plain', 'github', 'team', 'share withdrawn'],
    ['plain', 'github', 'team', 'manager left'],
    ['plain', 'github', 'team', 'key replaced'],
    ['plain', 'github', 'team', 'target changed'],
    ['plain', 'github', 'team', 'manager demoted'],
    ['plain', 'github', 'team', 'environment deleted'],
    ['plain', 'github', 'team', 'deployment temporarily unavailable'],
    ['plain', 'github', 'team', 'manager left before Broker withdrawal'],
    ['plain', 'github', 'team', 'trigger edited before Home refusal'],
    ['plain', 'github', 'personal', 'environment deleted'],
    ['plain', 'shared', 'personal', 'save push trigger again'],
    ['plain', 'github', 'team', 'save push trigger again'],
    ['plain', 'github', 'personal', 'save signed push trigger again'],
] as const)('runs offline Deploy on push with %s account credentials and %s webhook setup (%s) %s', async (accountMode, forge, ownership, change) => {
    const app = createGitHubApp(73, 'Acme');
    const deploymentRequests: unknown[] = [];
    const journey = await openGitHubJourney([app], deploymentRequests, accountMode, forge);
    let deploymentWorker = change === 'share withdrawn' ? undefined : startDeploymentWorker();
    try {
        const repo = { id: 123, name: 'app', full_name: 'Acme/app', owner: { login: 'Acme' } };
        const post = async (path: string, value: unknown, token = journey.token) => {
            const response = await journey.inject(path, { method: 'POST', headers: {
                authorization: 'Bearer ' + token, 'content-type': 'application/json',
            }, body: JSON.stringify(value) });
            expect(response.statusCode, response.body).toBeLessThan(300);
            return response.json();
        };
        const shared = forge === 'shared' ? await (async () => {
            const created = await journey.createManually(homeOwner, app);
            if (created.kind !== 'succeeded') throw new Error(JSON.stringify(created));
            const { registration } = created.value;
            const verified = await journey.finishInItsOwnBrowser(
                await journey.verifyInstallation(homeOwner, registration, app),
                await journey.verifyInstallation(homeOwner, registration, app), 'admin', 'invalid_state');
            expect(verified.landed.searchParams.get('verified')).toBe('1');
            const route = 'wh_route_' + randomBytes(16).toString('base64url');
            vi.stubEnv('HAPPIER_ALWAYS_ON_GITHUB_APP_REGISTRATION_ID', registration.id);
            vi.stubEnv('HAPPIER_ALWAYS_ON_GITHUB_WEBHOOK_ROUTE_ID', route);

            const targetMaterialization = await seedOfflineGitHubWatcher(journey);
            const install = await post(GITHUB_HOME_APP_INSTALL_PATH_V1, { repository: repo.full_name, targetMaterialization });
            expect(install).toMatchObject({ authorizeUrl: expect.any(String) });
            const result = GithubHomeAppInstallResultV1Schema.parse(install);
            if (!('authorizeUrl' in result)) throw new Error('Expected the App to open GitHub installation approval');
            const browser = await journey.openBrowser(result.authorizeUrl);
            const approval = await journey.land(await journey.returnFromGitHub(browser, 'admin'), browser);
            const returned = GithubHomeAppInstallationV1Schema.parse(JSON.parse(approval.searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation)!));
            const sourceInstanceId = `github:installation:${returned.installationId}`;
            const { webhookEndpointId } = PluginWebhookEndpointEnsureResultV1Schema.parse(await post(
                PluginWebhookActionHttpPathsV1['plugin.webhook.endpoint.ensure'], {
                    webhookContribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, targetMaterialization, sourceInstanceId,
                    setup: { kind: 'githubSharedInstallationV1', installationId: returned.installationId,
                        installationAuthorizationRef: returned.installationAuthorizationRef },
                    idempotencyKey: randomUUID(),
                }));
            return { registration, route, webhookEndpointId };
        })() : null;
        const forgeKind = forge.startsWith('gitlab') ? 'gitlab' : 'github';
        const forgeOrigin = forgeKind === 'gitlab' ? 'https://gitlab.com' : 'https://github.com';

        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherToken = await createAccountTokenForTests(other.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const team = ownership === 'team' ? await db.team.create({ data: { name: 'Deployment team' } }) : null;
        if (team) await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: journey.accountId, role: 'owner' },
            { teamId: team.id, accountId: other.id, role: 'admin' },
        ] });
        const createEnvironment = async (accountId: string, token: string, teamId?: string) => {
            const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
                serverId: journey.homeId, requestKey: randomUUID(), name: repo.full_name, audience: [],
                ...(teamId ? { owner: { kind: 'team' as const, teamId } } : {}),
                repository: { provider: { id: forgeKind, kind: forgeKind, displayName: forgeKind, baseUrl: forgeOrigin },
                    repository: { nameWithOwner: repo.full_name, defaultBranch: 'main' }, protocol: 'https' },
            }));
            if (!source.ok) throw new Error(source.error);
            const env = DeploymentEnvironmentCreateResultV1Schema.parse(await post('/v1/deployments/environments', {
                serverId: journey.homeId, projectSourceId: source.source.id, requestKey: randomUUID(),
                controllerMachineId: null, name: 'Hosted Git deployment', purpose: 'standard', protection: 'nonProduction',
                deployerMode: 'managers', definition: { from: 'repository', ref: 'main' },
            }, token));
            if (!env.ok) throw new Error(env.error);
            return { source: source.source, env };
        };
        const { source, env } = await createEnvironment(journey.accountId, journey.token, team?.id);
        const otherEnvironment = (await createEnvironment(other.id, otherToken)).env;

        const { createSavedSecretResource } = await import('../../../../../ui/sources/sync/ops/settings/savedSecretResourceOperations');
        const secret = await createSavedSecretResource({
            scope: journey.scope, name: 'Deploy key', kind: 'token', value: 'vercel-fixture-token',
            accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents: [HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1],
        });
        expect(secret, JSON.stringify(secret)).toMatchObject({ ok: true, resourceRef: expect.any(String), revision: 1 });
        if (!secret.ok) throw new Error(JSON.stringify(secret));
        const { parseSavedSecretRefV1 } = await import('@happier-dev/protocol/account/settings/savedSecretReferenceV1');
        const selected = parseSavedSecretRefV1(secret.resourceRef);
        if (selected.kind !== 'shared_resource') throw new Error('Expected the saved Deploy key');
        const teamCredentialResourceId = team ? randomUUID() : undefined;
        const hostedCredential = { resourceId: selected.resourceId, resourceRevision: secret.revision,
            ...(teamCredentialResourceId ? { teamCredentialResourceId } : {}) };
        const shareSource = { v: 1, kind: 'saved_secret', resourceId: selected.resourceId, resourceRevision: secret.revision } as const;
        if (team && teamCredentialResourceId) {
            const share = {
                resourceId: teamCredentialResourceId, source: shareSource, sessionUsePolicy: 'personal_allowed',
                brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: ['brokered'],
                groupGrants: [], memberGrants: [], usageLimits: [],
            } as const;
            if (accountMode === 'e2ee') {
                const memberships = await db.teamMembership.findMany({
                    where: { teamId: team.id, accountId: { in: [journey.accountId, other.id] } },
                });
                const { createTeamCredentialResource } = await import('../../../../../ui/sources/sync/ops/teams/teamCredentialOperations');
                const displayName = await prepareCurrentE2eePrivateLabelForAccount(journey.accountId,
                    teamCredentialDisplayNamePrivateLabelBindingV1(teamCredentialResourceId), 'Deploy key', { teamIds: [team.id] });
                const saved = await createTeamCredentialResource({
                    ...share, allMembersAllowedRoutes: null, groupGrants: [], usageLimits: [],
                    memberGrants: memberships.map(({ id }) => ({ teamMembershipId: id, allowedRoutes: ['brokered'] })),
                    scope: journey.scope, address: { serverId: journey.scope.serverId, teamId: team.id },
                    confirmedByPresentUser: true, displayName, deliveryPolicy: { preferredAllowedModes: ['brokered'] },
                });
                expect(saved, JSON.stringify(saved)).toMatchObject({ kind: 'succeeded' });
            } else {
                await post(homeDomainActionPathForMethod('teams.credentials.create', 'POST'), {
                    ...share, teamId: team.id, displayName: { content: { t: 'plain', v: 'Deploy key' }, recipients: [] },
                });
            }
        }
        const pluginId = 'happier.deploy.vercel';
        const provider = DeploymentTargetLinkProviderContentV1Schema.parse({
            sourceMethod: 'gitIntegration', credentialPrincipal: { kind: 'account', accountId: journey.accountId,
                purpose: { consumer: { pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                target: { kind: 'hosted', hostedCredential } },
            providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            repositoryAccess: { status: 'ready', repository: normalizeScmHostingRepositoryIdentity({
                kind: forgeKind, deployment: forgeOrigin, repository: repo.full_name,
            }) },
            preparedNative: { projectName: 'fixture', gitSource: forgeKind === 'gitlab'
                ? { type: 'gitlab', projectId: String(repo.id) } : { type: 'github', repoId: String(repo.id) } },
        });
        const [{ captureLazyActionAccountContext }, { createUiDeploymentActionDeps }] = await Promise.all([
            import('../../../../../ui/sources/sync/ops/actions/actionAccountContext'),
            import('../../../../../ui/sources/sync/api/deployments/deploymentActions'),
        ]);
        const linkEnvironment = async (environment: typeof env) => {
            const requestKey = randomUUID();
            const linkId = deriveDeploymentTargetLinkIdV1(environment.environmentId, requestKey);
            const account = await captureLazyActionAccountContext(journey.scope.serverId);
            try {
                const linked = await createUiDeploymentActionDeps(account).deploymentAction!(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, {
                    serverId: journey.scope.serverId, environmentId: environment.environmentId, expectedRevision: environment.revision, requestKey,
                    role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                    source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                    hostedProvider: { t: 'plain', v: provider },
                }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
                expect(linked, JSON.stringify(linked)).toMatchObject({ ok: true, targetLinkId: linkId });
                return linkId;
            } finally {
                account.dispose();
            }
        };
        const targetLinkId = await linkEnvironment(env);

        if (team) await journey.switchAdministrator(other.id);
        const { listWorkflowTriggerSets, removeWorkflowTrigger, updateWorkflowTrigger, writeAccountTriggerEnabled } = await import('../../../../../ui/sources/sync/domains/workflows/workflowTriggerActions');
        const { readHostedDeploymentPushSource, saveDeploymentPushTrigger } = await import('../../../../../ui/sources/components/workflows/triggers/deploymentPushSetup');
        const { installRealActionExecutorModuleLoader } = await import('../../../../../ui/sources/dev/testkit/harness/actionHomesHttpHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('../../../../../ui/sources/sync/domains/scope/activeServerAccountScope');
        const disposeExecutorLoader = await installRealActionExecutorModuleLoader();
        try {
            let accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime?.isCurrent()) throw new Error('Expected the composed App to have an active Account');
            const config = {
                environment: { serverId: journey.scope.serverId, projectSourceId: source.id, environmentId: env.environmentId },
                targetLinkId, hosted: true as const, repository: repo.full_name, repositoryId: String(repo.id),
                ...(forgeKind === 'gitlab' ? { provider: { kind: 'gitlab' as const, baseUrl: forgeOrigin } } : {}),
            };
            const stageForAccount = async (manager?: Readonly<{ id: string; token: string }>) => {
                const { createUiConnectedAccountBroker } = await import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker');
                const { stageHostedRepositoryPush } = await import('../../../../../ui/sources/components/workflows/triggers/hostedRepositoryPushSetup');
                const service = forgeKind === 'gitlab' ? GITLAB_CONNECTED_ACCOUNT_SERVICE : GITHUB_CONNECTED_ACCOUNT_SERVICE;
                const credential = { service, accountId: 'repository-writer' };
                const context = await captureLazyActionAccountContext(journey.scope.serverId);
                try {
                    const broker = createUiConnectedAccountBroker(context);
                    if (!broker) throw new Error('Expected the App to bind the connected account Broker');
                    const linked = await broker.saveTyped({ ...credential, intent: 'connect',
                        authenticationModeId: forgeKind === 'gitlab' ? 'personal-access-token' : 'fine-grained-pat',
                        credentialKind: 'token', expectedConfigurationRevision: '0',
                        expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null,
                        sourceCustody: { kind: 'host' }, stagedCredentials: { token: 'fixture-forge-pat' },
                        displayName: 'Repository administrator', scopes: [],
                    });
                    expect(linked, JSON.stringify(linked)).toMatchObject({ status: 'connected', account: credential });
                } finally {
                    context.dispose();
                }
                if (team && teamCredentialResourceId && manager) {
                    const { prepareInstalledBrokerEntry } = await import('../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming');
                    const signer = await prepareInstalledBrokerEntry({
                        homeId: journey.homeId, accountId: manager.id, credentials: { token: manager.token },
                        encryptionMode: 'plain', isCurrent: () => true,
                    }, {
                        brokerId: journey.pin.brokerId, wrappingKey: journey.pin.wrappingKey, secret: 'unused-fixture-secret',
                        entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                            ref: { savedSecret: randomUUID(), revision: 1 }, settings: {}, destination: null },
                    });
                    if (!signer) throw new Error('Expected the Team manager’s Account signer');
                    await db.account.update({ where: { id: manager.id }, data: {
                        plainBrokerSigningPublicKey: Buffer.from(signer.signedEntry.entry.ownerSigningPublicKey, 'base64url'),
                    } });
                    await journey.switchAdministrator(journey.accountId);
                    const sharer = await captureLazyActionAccountContext(journey.scope.serverId);
                    try {
                        const broker = createUiConnectedAccountBroker(sharer);
                        if (!broker) throw new Error('Expected the key owner to bind the Broker');
                        await broker.share({ teamId: team.id, resourceId: teamCredentialResourceId, source: shareSource,
                            shareAgainForAccountId: manager.id });
                    } finally {
                        sharer.dispose();
                    }
                    await journey.switchAdministrator(manager.id);
                    accountLifetime = captureActiveServerAccountScopeLifetime();
                    if (!accountLifetime?.isCurrent()) throw new Error('Expected the Team manager to be signed in');
                }
                if (!accountLifetime?.isCurrent()) throw new Error('Expected the composed App to have an active Account');
                const staged = await stageHostedRepositoryPush(config, credential, accountLifetime, new AbortController().signal);
                expect(staged.askOnly).toBe(forge === 'gitlab-token');
                await staged.register();
                expect(journey.hook.url).toMatch(/^https:\/\/github-home.test\//u);
                expect(journey.hook.secret).toBeTruthy();
                if (!staged.askOnly) expect(journey.homeMessages.join(' ')).not.toContain(journey.hook.secret);
                return staged.source;
            };
            const trigger = shared
                ? await readHostedDeploymentPushSource(config.repository, config.repositoryId, accountLifetime)
                : await stageForAccount(team ? { id: other.id, token: otherToken } : undefined);
            if (trigger.observationTransport.kind !== 'durablePush') throw new Error('Expected a push endpoint');
            const { webhookEndpointId } = trigger.observationTransport;
            if (team && !change && accountMode === 'plain') {
                const where = { teamId_accountId: { teamId: team.id, accountId: other.id } };
                await db.teamMembership.update({ where, data: { role: 'member' } });
                try {
                    await expect(saveDeploymentPushTrigger(config, trigger, 'automatic', 'main', { accountLifetime })).rejects.toThrow();
                } finally {
                    await db.teamMembership.update({ where, data: { role: 'admin' } });
                }
            }
            const signedReplay = change === 'save signed push trigger again';
            // Keep the original and replacement permissions in the push's signed second.
            if (signedReplay) vi.useFakeTimers({ toFake: ['Date'] });
            const saveStart = journey.homeStatuses.length;
            const saved = await saveDeploymentPushTrigger(config, trigger, !team && accountMode === 'e2ee' ? 'ask' : 'automatic', 'main', { accountLifetime }).catch((cause: unknown) => {
                throw new Error(`The App save failed after ${JSON.stringify(journey.homeStatuses.slice(saveStart))}`, { cause });
            });
            expect(saved.set.triggers).toEqual([expect.objectContaining({
                observation: expect.objectContaining({ kind: 'durablePush', webhookEndpointId }),
            })]);
            const pushedAt = Math.floor(Date.now() / 1000);
            const deliver = (id: string, sha: string, secret = shared ? app.keys.webhookSecret : journey.hook.secret, githubPushedAt: number | null = pushedAt, branch = 'main') => {
                if (!shared && forgeKind === 'gitlab') {
                    const time = String(pushedAt);
                    const body = JSON.stringify({ object_kind: 'push', project: { id: repo.id, path_with_namespace: repo.full_name,
                        web_url: 'https://gitlab.com/' + repo.full_name, default_branch: 'main' },
                        ref: 'refs/heads/' + branch, before: 'a'.repeat(40), after: sha });
                    if (forge === 'gitlab-token') {
                        return journey.inject(new URL(journey.hook.url).pathname, { method: 'POST', body,
                            headers: { 'content-type': 'application/json', 'x-gitlab-token': secret,
                                'x-gitlab-webhook-uuid': id, 'webhook-timestamp': '1' } });
                    }
                    const signature = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
                        .update(id + '.' + time + '.' + body).digest('base64');
                    return journey.inject(new URL(journey.hook.url).pathname, { method: 'POST', body,
                        headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': time, 'webhook-signature': 'v1,' + signature } });
                }
                const body = JSON.stringify({ ...(shared ? { installation: { id: app.installationId } } : {}),
                    repository: shared ? repo : { ...repo, ...(githubPushedAt === null ? {} : { pushed_at: githubPushedAt }), default_branch: 'main',
                        html_url: 'https://github.com/' + repo.full_name }, ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha });
                return journey.inject(shared ? '/v1/plugins/webhooks/' + shared.route : new URL(journey.hook.url).pathname, {
                    method: 'POST', body, headers: { 'content-type': 'application/json', 'x-github-delivery': id,
                        'x-github-event': 'push', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex') },
                });
            };
            if (!team && accountMode === 'e2ee') {
                if (forge === 'gitlab-token') {
                    const refused = await deliver('encrypted-approval', 'b'.repeat(40), 'wrong-token');
                    expect(refused.statusCode, refused.body).toBe(401);
                }
                const push = await deliver('encrypted-approval', 'b'.repeat(40));
                expect(push.statusCode, push.body).toBe(202);
                if (forge === 'gitlab-token') {
                    const retry = await deliver('encrypted-approval', 'b'.repeat(40));
                    expect(retry.statusCode, retry.body).toBe(202);
                }
                const { decodeArtifactKindV1, readArtifactKindFromHintV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
                const approvals = (await db.artifact.findMany({ where: { accountId: journey.accountId } }))
                    .filter(row => readArtifactKindFromHintV1(decodeArtifactKindV1(row.kind).kindHint) === APPROVAL_ARTIFACT_KINDS_V1.builtIn);
                expect(approvals).toHaveLength(1);
                expect(Buffer.from(approvals[0]!.body).includes('b'.repeat(40))).toBe(false);
                expect(deploymentRequests).toHaveLength(0);
                const { getStorage } = await import('../../../../../ui/sources/sync/domains/state/storage');
                getStorage().getState().resetWorkflowTriggerSets();
                const serverId = await journey.signInOnSecondDevice();
                const { createDefaultActionExecutor } = await import('../../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
                const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => serverId });
                const approved = await executor.execute('approval.request.decide', { artifactId: approvals[0]!.id, decision: 'approve' }, {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId,
                });
                expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
                await expect.poll(() => db.deployment.count({ where: { environmentId: env.environmentId, state: 'succeeded' } })).toBe(1);
                expect(deploymentRequests).toEqual([expect.objectContaining({ project: 'prj_exact', gitSource: expect.objectContaining({ sha: 'b'.repeat(40) }) })]);
                if (forge === 'gitlab-token') {
                    const secondAppLifetime = captureActiveServerAccountScopeLifetime();
                    if (!secondAppLifetime?.isCurrent()) throw new Error('Expected the second App to have an active Account');
                    expect(getStorage().getState().workflowTriggerSetsById).toEqual({});
                    const [set] = await listWorkflowTriggerSets({ scope: 'account_inline' }, { accountLifetime: secondAppLifetime });
                    if (!set) throw new Error('Expected the second App to open the saved trigger');
                    const opened = getStorage().getState().workflowTriggerSetsById[set.automationId];
                    const triggerId = opened?.triggers[0]?.id;
                    if (!triggerId) throw new Error('Expected the store to have the opened trigger');
                    expect(opened.context?.actionAsks).toContain(triggerId);
                    const update = (expectedRevision: number, patch: Parameters<typeof updateWorkflowTrigger>[0]['patch']) =>
                        updateWorkflowTrigger({ automationId: opened.automationId, triggerId, expectedRevision, patch },
                            { accountLifetime: secondAppLifetime });
                    const edited = await update(opened.revision, { deployment: { branch: 'release', brokerManaged: true } });
                    expect(edited.set.context?.actionAsks).toContain(triggerId);
                    const next = await deliver('edited-branch', 'c'.repeat(40), undefined, undefined, 'release');
                    expect(next.statusCode, next.body).toBe(202);
                    const afterEdit = (await db.artifact.findMany({ where: { accountId: journey.accountId } }))
                        .filter(row => readArtifactKindFromHintV1(decodeArtifactKindV1(row.kind).kindHint) === APPROVAL_ARTIFACT_KINDS_V1.builtIn);
                    expect(afterEdit).toHaveLength(2);
                    expect(deploymentRequests).toHaveLength(1);

                    const readStored = () => Promise.all([
                        db.automation.findUniqueOrThrow({ where: { id: opened.automationId } }),
                        db.automationTrigger.findMany({ where: { automationId: opened.automationId } }),
                    ]);
                    const beforeRefusal = await readStored();
                    await expect.soft(update(edited.set.revision, { actionApproval: 'automatic' }))
                        .rejects.toMatchObject({ rawCode: 'gitlab_webhook_signing_unavailable' });
                    expect(await readStored()).toEqual(beforeRefusal);
                }
                if (!shared) {
                    const { removeWorkflowTrigger } = await import('../../../../../ui/sources/sync/domains/workflows/workflowTriggerActions');
                    journey.hook.refuseRemoval = forge === 'gitlab';
                    const removed = await removeWorkflowTrigger({ automationId: saved.set.automationId },
                        { accountLifetime: captureActiveServerAccountScopeLifetime(), confirmed: true });
                    if (journey.hook.refuseRemoval) {
                        expect(removed).toMatchObject({ deleted: true, postWriteFailure: { errorCode: 'removal_unconfirmed' } });
                        expect(journey.hook.removed).toBe(false);
                        const { createUiConnectedAccountBroker } = await import('../../../../../ui/sources/sync/ops/connectedAccounts/connectedAccountBroker');
                        const { readPresentationNotices, retirePresentationNotice } =
                            await import('../../../../../ui/sources/components/sessions/presentation/presentationNotices');
                        const context = await captureLazyActionAccountContext(serverId);
                        try {
                            retirePresentationNotice();
                            const broker = createUiConnectedAccountBroker(context);
                            const row = await broker?.readCredential({ service: GITLAB_CONNECTED_ACCOUNT_SERVICE, accountId: 'repository-writer' });
                            if (!broker || !row) throw new Error('Expected the App to find the connected repository credential');
                            expect(await broker.withdraw(row)).toBe(true);
                            expect(journey.hook.removalAttempts).toBe(2);
                            expect(readPresentationNotices()).toEqual([expect.objectContaining({ severity: 'warning', code: 'removal_unconfirmed',
                                message: expect.stringContaining('GitLab') })]);
                        } finally {
                            retirePresentationNotice();
                            context.dispose();
                        }
                    } else {
                        expect(removed).toMatchObject({ deleted: true });
                        expect(journey.hook.removed).toBe(true);
                    }
                }
                return;
            }
            if (change === 'save push trigger again' || signedReplay) {
                const firstSha = 'b'.repeat(40);
                const laterSha = 'c'.repeat(40);
                const deliveryId = randomUUID();
                const pushTime = signedReplay ? pushedAt : null;
                const readDeployments = () => db.deployment.findMany({
                    where: { environmentId: env.environmentId }, orderBy: { requestedAt: 'asc' },
                    select: { id: true, state: true },
                });
                const first = await deliver(deliveryId, firstSha, undefined, pushTime);
                expect(first.statusCode, first.body).toBe(202);
                await expect.poll(readDeployments).toEqual([{ id: expect.any(String), state: 'succeeded' }]);
                const firstResult = await readDeployments();
                expect(deploymentRequests).toHaveLength(1);
                const repeat = await deliver(deliveryId, firstSha, undefined, pushTime);
                expect(repeat.statusCode, repeat.body).toBe(202);
                await deploymentWorker?.settled();
                expect(deploymentRequests).toHaveLength(1);

                const savedTrigger = saved.set.triggers[0]!;
                const enrollmentStart = journey.homeStatuses.length;
                const edited = await updateWorkflowTrigger({
                    automationId: saved.set.automationId, triggerId: savedTrigger.id, expectedRevision: saved.set.revision,
                    patch: { deployment: { branch: 'main', brokerManaged: true } },
                }, { accountLifetime });
                expect(edited.set.triggers).toMatchObject([{ id: savedTrigger.id }]);
                expect(journey.homeMessages.slice(enrollmentStart).filter(message =>
                    message.startsWith(HOME_BROKER_PERMISSIONS_PATH_V1 + ' '))).toEqual([
                    expect.stringContaining('"replaces":{"permissionId":'),
                ]);
                expect(journey.homeStatuses.slice(enrollmentStart)).toContainEqual({
                    path: HOME_BROKER_PERMISSIONS_PATH_V1, status: 201,
                });

                const redelivery = await deliver(deliveryId, firstSha, undefined, pushTime);
                expect(redelivery.statusCode, redelivery.body).toBe(202);
                await deploymentWorker?.settled();
                expect.soft(deploymentRequests, 'platform creates after the same delivery and permission replacement').toHaveLength(1);
                expect.soft(await readDeployments()).toEqual(firstResult);

                if (signedReplay) {
                    const oldPush = await deliver(randomUUID(), 'd'.repeat(40), undefined, pushedAt - 1);
                    expect(oldPush.statusCode, oldPush.body).toBe(202);
                    await deploymentWorker?.settled();
                    expect(deploymentRequests).toHaveLength(1);
                    expect(await readDeployments()).toEqual(firstResult);
                }
                if (signedReplay) vi.setSystemTime(new Date((pushedAt + 1) * 1000));
                const later = await deliver(randomUUID(), laterSha, undefined, signedReplay ? pushedAt + 1 : null);
                expect(later.statusCode, later.body).toBe(202);
                const expectDeployRequest = (sha: string) => expect.objectContaining({
                    project: 'prj_exact', gitSource: expect.objectContaining({ sha }),
                });
                await expect.poll(readDeployments).toEqual([...firstResult, { id: expect.any(String), state: 'succeeded' }]);
                expect(deploymentRequests).toEqual([expectDeployRequest(firstSha), expectDeployRequest(laterSha)]);

                if (shared) {
                    const disabled = await writeAccountTriggerEnabled(edited.set, savedTrigger.id, false, accountLifetime);
                    expect(disabled.set.triggers).toMatchObject([{ id: savedTrigger.id, enabled: false }]);
                    expect(disabled.postWriteFailure).toBeUndefined();
                    const refusedId = randomUUID();
                    const refusedSha = 'e'.repeat(40);
                    const refused = await deliver(refusedId, refusedSha);
                    expect(refused.statusCode, refused.body).toBe(202);
                    await deploymentWorker?.settled();
                    expect(deploymentRequests).toHaveLength(2);
                    expect(await readDeployments()).toHaveLength(2);
                    const restored = await writeAccountTriggerEnabled(disabled.set, savedTrigger.id, true, accountLifetime);
                    expect(restored.set.triggers).toMatchObject([{ id: savedTrigger.id, enabled: true }]);
                    const retried = await deliver(refusedId, refusedSha);
                    expect(retried.statusCode, retried.body).toBe(202);
                    await expect.poll(readDeployments).toHaveLength(3);
                    await deploymentWorker?.settled();
                    expect(deploymentRequests).toHaveLength(3);
                    expect(deploymentRequests[2]).toEqual(expectDeployRequest(refusedSha));

                    const second = await createEnvironment(journey.accountId, journey.token);
                    const secondLink = await linkEnvironment(second.env);
                    await saveDeploymentPushTrigger({
                        ...config,
                        environment: { ...config.environment, projectSourceId: second.source.id, environmentId: second.env.environmentId },
                        targetLinkId: secondLink,
                    }, trigger, 'automatic', 'main', { accountLifetime });
                    const fanoutId = randomUUID();
                    const fanoutSha = 'f'.repeat(40);
                    const priorIds = (await readDeployments()).map(receipt => receipt.id);
                    for (let delivery = 0; delivery < 2; delivery++) {
                        const reply = await deliver(fanoutId, fanoutSha);
                        expect(reply.statusCode, reply.body).toBe(202);
                    }
                    await expect.poll(() => db.deployment.findMany({
                        where: { environmentId: { in: [env.environmentId, second.env.environmentId] }, id: { notIn: priorIds } },
                        select: { environmentId: true, targetLinkId: true, state: true },
                    })).toEqual(expect.arrayContaining([
                        { environmentId: env.environmentId, targetLinkId, state: 'succeeded' },
                        { environmentId: second.env.environmentId, targetLinkId: secondLink, state: 'succeeded' },
                    ]));
                    expect(deploymentRequests).toHaveLength(5);
                    expect(deploymentRequests.slice(3)).toEqual([expectDeployRequest(fanoutSha), expectDeployRequest(fanoutSha)]);
                }
                return;
            }
            const first = await deliver('shared-push-a', 'b'.repeat(40));
            const duplicate = await deliver(team || forgeKind === 'gitlab' ? 'shared-push-a' : 'shared-push-b', 'b'.repeat(40));
            expect(first.statusCode, first.body).toBe(202);
            expect(duplicate.statusCode, duplicate.body).toBe(202);
            const readOwnReceipts = () => db.deployment.findMany({ where: { environmentId: env.environmentId },
                select: { state: true, targetLinkId: true, requestedByAccountId: true, acceptedControllerMachineId: true } });
            const terminalReceipt = { state: 'succeeded', targetLinkId, requestedByAccountId: team ? other.id : journey.accountId,
                acceptedControllerMachineId: null };
            const expectDeployRequest = (sha: string) => expect.objectContaining({ project: 'prj_exact',
                gitSource: expect.objectContaining({ sha }) });
            if (change === 'share withdrawn' && teamCredentialResourceId) {
                expect(deploymentRequests).toHaveLength(0);
                await expect(db.deployment.count({ where: { environmentId: env.environmentId } })).resolves.toBe(1);
                const { revision } = await db.teamCredentialResource.findUniqueOrThrow({ where: { id: teamCredentialResourceId } });
                await post(homeDomainActionPathForMethod('teams.credentials.delete', 'POST'), {
                    resourceId: teamCredentialResourceId, expectedRevision: revision,
                });
                deploymentWorker = startDeploymentWorker();
            }
            await expect.poll(readOwnReceipts).toEqual([terminalReceipt]);
            await deploymentWorker?.settled();
            expect(deploymentRequests).toEqual([expectDeployRequest('b'.repeat(40))]);

            if (change === 'deployment temporarily unavailable') {
                const triggerId = saved.set.triggers[0]!.id;
                const previous = process.env.HAPPIER_FEATURE_DEPLOYMENTS__ENABLED;
                try {
                    vi.stubEnv('HAPPIER_FEATURE_DEPLOYMENTS__ENABLED', '0');
                    const push = await deliver('deployments-unavailable', 'c'.repeat(40));
                    expect(push.statusCode, push.body).toBe(503);
                    await expect(db.automationTrigger.findUnique({ where: { id: triggerId } }))
                        .resolves.toMatchObject({ enabled: true });
                    await expect(db.automationTriggerDisposition.count({ where: { triggerId } })).resolves.toBe(0);
                    await expect(readOwnReceipts()).resolves.toEqual([terminalReceipt]);
                } finally {
                    vi.stubEnv('HAPPIER_FEATURE_DEPLOYMENTS__ENABLED', previous);
                }
                const retry = await deliver('deployments-unavailable', 'c'.repeat(40));
                expect(retry.statusCode, retry.body).toBe(202);
                await expect.poll(readOwnReceipts).toEqual([terminalReceipt, terminalReceipt]);
                expect(deploymentRequests).toEqual([expectDeployRequest('b'.repeat(40)), expectDeployRequest('c'.repeat(40))]);
                return;
            }

            if (change === 'manager demoted' || change === 'environment deleted' || change === 'manager left before Broker withdrawal'
                || change === 'trigger edited before Home refusal') {
                const savedTrigger = saved.set.triggers[0]!;
                const triggerId = savedTrigger.id;
                const newerRevision = change === 'trigger edited before Home refusal' ? savedTrigger.revision + 1 : undefined;
                const demoteManager = async () => {
                    if (!team) throw new Error('Expected the Team deployment');
                    await db.teamMembership.update({ where: { teamId_accountId: { teamId: team.id, accountId: other.id } }, data: { role: 'member' } });
                };
                if (newerRevision !== undefined) {
                    journey.beforeNextAdmittedWebhookResponse(async () => {
                        await db.automationTrigger.update({ where: { id: triggerId }, data: { revision: newerRevision } });
                        await demoteManager();
                    });
                } else if (change === 'manager demoted') {
                    await demoteManager();
                    const replay = await deliver('shared-push-a', 'b'.repeat(40));
                    expect(replay.statusCode, replay.body).toBe(202);
                    await expect(db.automationTrigger.findUnique({ where: { id: triggerId } }))
                        .resolves.toMatchObject({ enabled: true });
                    await expect(db.automationTriggerDisposition.count({ where: { triggerId } })).resolves.toBe(0);
                } else if (change === 'manager left before Broker withdrawal') {
                    if (!team) throw new Error('Expected the Team deployment');
                    journey.brokerAvailability.permissionWithdrawal = false;
                    expect(await post('/v1/teams/members/leave', { v: 1, teamId: team.id }, otherToken)).toMatchObject({ status: 'removed' });
                    await expect(db.teamMembership.findUnique({ where: { teamId_accountId: { teamId: team.id, accountId: other.id } } }))
                        .resolves.toBeNull();
                } else {
                    await db.deploymentEnvironment.update({ where: { id: env.environmentId }, data: { deletedAt: new Date() } });
                }
                const readHistory = () => db.automationTriggerDisposition.findMany({ where: { triggerId } });
                const push = await deliver('after-deployment-access-change', 'c'.repeat(40));
                expect(push.statusCode, push.body).toBe(202);
                await expect.soft(db.automationTrigger.findUnique({ where: { id: triggerId } }))
                    .resolves.toMatchObject(newerRevision === undefined ? { enabled: false } : { enabled: true, revision: newerRevision });
                const history = await readHistory();
                expect.soft(history).toEqual(newerRevision === undefined ? [expect.objectContaining({
                    disposition: 'source_unavailable', reasonCode: 'deployment_access_denied',
                })] : []);
                const retry = await deliver('after-deployment-access-change', 'c'.repeat(40));
                expect(retry.statusCode, retry.body).toBe(202);
                expect(await readHistory()).toEqual(history);
                await deploymentWorker?.settled();
                await expect(readOwnReceipts()).resolves.toEqual([terminalReceipt]);
                expect(deploymentRequests).toEqual([expectDeployRequest('b'.repeat(40))]);
                return;
            }

            if (team && teamCredentialResourceId && change) {
                expect(await db.machine.count({ where: { accountId: { in: [journey.accountId, other.id] } } })).toBe(0);
                if (change === 'manager left') {
                    await post('/v1/teams/members/leave', { v: 1, teamId: team.id }, otherToken);
                } else if (change === 'target changed') {
                    const { storePlainArtifactDbBytes } = await import('@/app/artifacts/artifactStoredContent');
                    const { encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
                    const { contentArtifactId } = await db.deploymentTargetLink.findUniqueOrThrow({ where: { id: targetLinkId } });
                    if (!contentArtifactId) throw new Error('Expected the Team target Artifact');
                    await journey.switchAdministrator(journey.accountId);
                    const alternate = await createSavedSecretResource({
                        scope: journey.scope, name: 'Another deploy key', kind: 'token', value: 'alternate-vercel-fixture-token',
                        accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents: [HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1],
                    });
                    if (!alternate.ok) throw new Error(JSON.stringify(alternate));
                    const alternateRef = parseSavedSecretRefV1(alternate.resourceRef);
                    if (alternateRef.kind !== 'shared_resource' || provider.credentialPrincipal.kind !== 'account'
                        || provider.credentialPrincipal.target.kind !== 'hosted') throw new Error('Expected saved credentials');
                    const changed = { ...provider, credentialPrincipal: { ...provider.credentialPrincipal,
                        target: { kind: 'hosted', hostedCredential: { ...hostedCredential,
                            resourceId: alternateRef.resourceId, resourceRevision: alternate.revision } },
                    } };
                    const body = storePlainArtifactDbBytes({
                        owner: { kind: 'team', teamId: team.id }, artifactId: contentArtifactId, field: 'body',
                        content: Buffer.from(encodePlainArtifactStoredContent({ body: JSON.stringify(changed) }), 'base64'),
                    });
                    if (!body) throw new Error('Expected stored target body');
                    await db.artifact.update({ where: { id: contentArtifactId }, data: { body } });
                } else if (change === 'key replaced') {
                    await journey.switchAdministrator(journey.accountId);
                    const { updateSavedSecretResourceInContext } = await import('../../../../../ui/sources/sync/ops/settings/savedSecretResourceOperations');
                    const keyOwner = await captureLazyActionAccountContext(journey.scope.serverId);
                    try {
                        await expect(updateSavedSecretResourceInContext(keyOwner, {
                            resourceId: hostedCredential.resourceId, expectedRevision: hostedCredential.resourceRevision,
                            nextValue: 'vercel-fixture-replacement-token',
                        })).resolves.toMatchObject({ ok: true });
                    } finally {
                        keyOwner.dispose();
                    }
                }
                const push = await deliver('after-credential-change', 'c'.repeat(40));
                expect(push.statusCode, push.body).toBe(202);
                const retry = await deliver('after-credential-change', 'c'.repeat(40));
                expect(retry.statusCode, retry.body).toBe(202);
                await deploymentWorker?.settled();
                const triggerId = saved.set.triggers[0]!.id;
                if (change === 'key replaced') {
                    await expect.poll(() => db.deployment.findMany({
                        where: { environmentId: env.environmentId, state: 'failed' },
                        select: { acceptedHostedOperation: true },
                    })).toMatchObject([
                        { acceptedHostedOperation: { outcome: { error: 'broker_credential_replaced' } } },
                    ]);
                } else if (change === 'target changed') {
                    await expect(db.deployment.count({ where: { environmentId: env.environmentId } })).resolves.toBe(1);
                } else {
                    await expect(db.automationTrigger.findUnique({ where: { id: triggerId } }))
                        .resolves.toMatchObject({ enabled: false });
                    await expect(db.automationTriggerDisposition.findMany({ where: { triggerId } }))
                        .resolves.toEqual(expect.arrayContaining([
                            expect.objectContaining({ reasonCode: 'broker_credential_withdrawn' }),
                        ]));
                }
                expect(deploymentRequests).toEqual([expectDeployRequest('b'.repeat(40))]);
                if (change === 'manager left') {
                    const whileOff = await deliver('while-off', 'd'.repeat(40));
                    expect(whileOff.statusCode, whileOff.body).toBe(202);
                    await expect(db.automationTriggerDisposition.count({
                        where: { triggerId, reasonCode: 'broker_credential_withdrawn' },
                    })).resolves.toBe(1);

                    const replacement = await db.account.create({ data: { encryptionMode: 'plain' } });
                    await db.teamMembership.create({ data: { teamId: team.id, accountId: replacement.id, role: 'admin' } });
                    const token = await createAccountTokenForTests(replacement.id, {
                        kind: 'account', authority: 'present_user', signIn: 'new',
                    });
                    await journey.switchAdministrator(replacement.id);
                    const newSource = await stageForAccount({ id: replacement.id, token });
                    const fresh = await saveDeploymentPushTrigger(config, newSource, 'automatic', 'main', { accountLifetime });
                    expect(fresh.set.triggers[0]?.id).not.toBe(triggerId);
                    await expect(db.automationTrigger.findUnique({ where: { id: triggerId } }))
                        .resolves.toMatchObject({ enabled: false });
                    const next = await deliver('replacement-manager', 'e'.repeat(40), journey.hook.secret, Math.ceil(Date.now() / 1000));
                    expect(next.statusCode, next.body).toBe(202);
                    await expect.poll(readOwnReceipts).toEqual(expect.arrayContaining([
                        terminalReceipt, { ...terminalReceipt, requestedByAccountId: replacement.id },
                    ]));
                    expect(deploymentRequests).toEqual([expectDeployRequest('b'.repeat(40)), expectDeployRequest('e'.repeat(40))]);
                }
                return;
            }
            if (team) {
                expect(journey.homeMessages.join(' ')).not.toContain('vercel-fixture-token');
                const next = await deliver('next-team-commit', 'c'.repeat(40));
                expect(next.statusCode, next.body).toBe(202);
                await expect.poll(readOwnReceipts).toEqual([terminalReceipt, terminalReceipt]);
                expect(deploymentRequests).toEqual([expectDeployRequest('b'.repeat(40)), expectDeployRequest('c'.repeat(40))]);
                await deploymentWorker?.settled();
                const { id: deploymentId } = await db.deployment.findFirstOrThrow({
                    where: { environmentId: env.environmentId }, orderBy: { requestedAt: 'desc' } });
                const manager = await captureLazyActionAccountContext(journey.scope.serverId);
                try {
                    const log = await createUiDeploymentActionDeps(manager).deploymentAction!(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, {
                        serverId: journey.scope.serverId, environmentId: env.environmentId, deploymentId, targetLinkId, kind: 'build', tail: true,
                    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
                    expect(log, JSON.stringify(log)).toMatchObject({ ok: true, logs: { page: {
                        text: 'Team push build output: [REDACTED]\n',
                    } } });
                } finally {
                    manager.dispose();
                }
                expect(journey.homeMessages.join(' ')).not.toContain('Team push build output');
            }
            if (!shared) {
                const removed = await removeWorkflowTrigger({ automationId: saved.set.automationId }, { accountLifetime, confirmed: true });
                expect(removed).toMatchObject({ deleted: true });
                expect(journey.hook.removed).toBe(true);
                return;
            }
            const { registration, route } = shared;
            const oldWebhookSecret = app.keys.webhookSecret;
            const previousEntries = await journey.entriesOf(registration.id);
            const readReference = async () => (await journey.readAccess(registration.id)).secrets.broker!.reference;
            const readRoute = () => db.pluginWebhookRoute.findUniqueOrThrow({ where: { opaqueRouteId: route } });
            const readStoredTriggers = () => db.automationTrigger.findMany({ where: { automationId: saved.set.automationId } });
            const previousReference = await readReference();
            const previousRoute = await readRoute();
            const previousTriggers = await readStoredTriggers();
            const renewed = createAppKeys('deploy-on-push-renewed');
            app.acceptedKeys.push(renewed.privateKey);
            await expect(journey.replaceKeys(registration, renewed)).resolves.toMatchObject({
                kind: 'succeeded', value: { registration: { id: registration.id, state: 'verified' } },
            });
            app.keys = renewed;
            await expect(readReference()).resolves.toEqual(previousReference);
            await expect(readRoute()).resolves.toEqual(previousRoute);
            await expect(readStoredTriggers()).resolves.toEqual(previousTriggers);
            const currentEntries = await journey.entriesOf(registration.id);
            const activeEntries = currentEntries.filter(entry => entry.sealed);
            expect(activeEntries).toHaveLength(1);
            expect(previousEntries.map(entry => entry.entry_digest)).not.toContain(activeEntries[0]?.entry_digest);
            const oldSignature = await deliver('retired-secret', 'c'.repeat(40), oldWebhookSecret);
            expect(oldSignature.statusCode, oldSignature.body).toBe(401);

            const next = await deliver('next-commit', 'c'.repeat(40));
            expect(next.statusCode, next.body).toBe(202);
            await expect.poll(readOwnReceipts).toEqual([terminalReceipt, terminalReceipt]);
            await deploymentWorker?.settled();
            expect(deploymentRequests).toEqual([expectDeployRequest('b'.repeat(40)), expectDeployRequest('c'.repeat(40))]);

            const apiHeaders = { authorization: 'Bearer ' + journey.token, 'content-type': 'application/json' };
            const path = '/v1/deployments/environments/' + env.environmentId;
            const readEnvironmentDetail = async () => {
                const response = await journey.inject(path + '?serverId=' + journey.scope.serverId, { headers: apiHeaders });
                expect(response.statusCode, response.body).toBe(200);
                const detail = DeploymentEnvironmentGetResultV1Schema.parse(response.json());
                if (!detail.ok) throw new Error(detail.error);
                return detail;
            };
            const readEnvironment = async () => (await readEnvironmentDetail()).environment;
            const { createDeploymentActions } = await import('../../../../../ui/sources/components/projects/deployments/deploymentActions');
            const uiDeployments = createDeploymentActions(accountLifetime, source.id);
            const testPush = async (label: string, commit: string, total: number) => {
                const response = await deliver(label, commit);
                expect(response.statusCode, response.body).toBe(202);
                await expect.poll(readOwnReceipts).toHaveLength(total);
                await deploymentWorker?.settled();
                expect(deploymentRequests).toHaveLength(total);
                expect(deploymentRequests.at(-1)).toEqual(expectDeployRequest(commit));
            };
            const bindings = await uiDeployments.setBindings({ environmentId: env.environmentId,
                expectedRevision: (await readEnvironment()).revision, remove: [],
                set: [{ purpose: 'variable', phase: 'runtime', name: 'JOURNEY_FLAG', source: { kind: 'value', value: 'ready' } }],
            }, { confirmed: true, actionRequestId: randomUUID() });
            expect(bindings, JSON.stringify(bindings)).toMatchObject({ ok: true, providerVariables: { persisted: true, failures: [] } });
            await testPush('after-saving-variable', '1'.repeat(40), 3);

            const environmentBeforeEdit = await readEnvironment();
            const editor = await captureLazyActionAccountContext(journey.scope.serverId);
            try {
                const artifact = await editor.readArtifactContent(environmentBeforeEdit.contentArtifactId, {
                    includeAssociatedContentOpener: true,
                });
                const currentContent = readDeploymentEnvironmentArtifactV1(environmentBeforeEdit, artifact);
                if (!currentContent.ok) throw new Error(currentContent.error);
                const name = 'Renamed Environment';
                const renamed = await editor.createArtifactDocument({
                    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name },
                    body: JSON.stringify({ ...currentContent.content, name }),
                });
                const environmentEdit = await journey.inject(path, { method: 'PATCH', headers: apiHeaders, body: JSON.stringify({
                    serverId: journey.scope.serverId, environmentId: env.environmentId, expectedRevision: environmentBeforeEdit.revision,
                    contentArtifactId: renamed.artifactId, contentHeaderVersion: renamed.revision.headerVersion,
                    contentBodyVersion: renamed.revision.bodyVersion,
                }) });
                expect(environmentEdit.statusCode, environmentEdit.body).toBe(200);
                expect(environmentEdit.json()).toMatchObject({ ok: true, revision: environmentBeforeEdit.revision + 1 });
            } finally {
                editor.dispose();
            }
            const renamedSource = await journey.inject('/v1/projects/sources/' + source.id, { method: 'PATCH', headers: apiHeaders,
                body: JSON.stringify({ serverId: journey.scope.serverId, sourceId: source.id, expectedRevision: source.revision,
                    patch: { name: 'Renamed Source' } }),
            });
            expect(renamedSource.statusCode, renamedSource.body).toBe(200);
            expect(renamedSource.json()).toMatchObject({ ok: true, source: { id: source.id, name: 'Renamed Source' } });
            await testPush('after-edit-and-rename', '2'.repeat(40), 4);

            const successor = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
            await journey.switchAdministrator(successor.id);
            const successorsKeys = createAppKeys('successor-deploy-on-push');
            app.acceptedKeys.push(successorsKeys.privateKey);
            const changed = await journey.replaceKeys(registration, successorsKeys);
            expect(changed, JSON.stringify(changed)).toMatchObject({ kind: 'succeeded' });
            app.keys = successorsKeys;
            const newReference = await readReference();
            expect(newReference.entryDigest).not.toBe(previousReference.entryDigest);
            expect((await readRoute()).privateBrokerCredential).toEqual({ reference: {
                v: 1, operator: 'github', homeId: newReference.homeId, brokerId: newReference.brokerId, entryDigest: newReference.entryDigest,
            } });
            await journey.switchAdministrator(journey.accountId);
            accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime?.isCurrent()) throw new Error('Expected to return to the original Account');
            const triggerId = saved.set.triggers[0]!.id;
            const readSet = async () => {
                const [set] = await listWorkflowTriggerSets({ automationId: saved.set.automationId }, { accountLifetime });
                if (!set) throw new Error('The deployment trigger is missing');
                return set;
            };
            const off = await readSet();
            expect(off.triggers).toMatchObject([{ id: triggerId, enabled: false }]);
            const retiredSignature = await deliver('previous-custodian', '4'.repeat(40), renewed.webhookSecret);
            expect(retiredSignature.statusCode, retiredSignature.body).toBe(401);
            const withoutPermission = await deliver('before-resigning', '4'.repeat(40));
            expect(withoutPermission.statusCode, withoutPermission.body).toBe(202);
            await deploymentWorker?.settled();
            expect(deploymentRequests).toHaveLength(4);

            const on = await writeAccountTriggerEnabled(off, triggerId, true, accountLifetime);
            expect(on.set.triggers).toMatchObject([{ id: triggerId, enabled: true }]);
            await testPush('after-resigning', '5'.repeat(40), 5);

            journey.brokerAvailability.permissionWithdrawal = false;
            const disabled = await writeAccountTriggerEnabled(on.set, null, false, accountLifetime);
            expect(disabled.set.enabled).toBe(false);
            expect(disabled.postWriteFailure).toBeDefined();
            expect(journey.brokerRequests).toContain(BROKER_WITHDRAW_PERMISSION_PATH_V1);
            journey.brokerAvailability.permissionWithdrawal = true;
            const afterOff = await deliver('after-disable', 'd'.repeat(40));
            expect(afterOff.statusCode, afterOff.body).toBe(202);
            await deploymentWorker?.settled();
            expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(5);
            expect(deploymentRequests).toHaveLength(5);
            expect(await db.deployment.count({ where: { environmentId: otherEnvironment.environmentId } })).toBe(0);
            expect(await db.automationRun.count({ where: { automationId: saved.set.automationId } })).toBe(0);
            const enabled = await writeAccountTriggerEnabled(disabled.set, null, true, accountLifetime);
            expect(enabled.set.enabled).toBe(true);
            await inTx(tx => disableDeploymentEnvironmentAutomationsInTx(tx, env.environmentId));
            const homeDisabled = await deliver('home-disable', 'e'.repeat(40));
            expect(homeDisabled.statusCode, homeDisabled.body).toBe(202);
            await deploymentWorker?.settled();
            expect(await db.deployment.count({ where: { environmentId: env.environmentId } })).toBe(5);
            expect((await writeAccountTriggerEnabled(await readSet(), null, true, accountLifetime)).set.enabled).toBe(true);
            await testPush('home-enable', 'f'.repeat(40), 6);

            const relinkTarget = async (replacesLinkId: string, credential: typeof hostedCredential) => {
                const current = await readEnvironmentDetail();
                const previousLink = current.targetLinks.find(link => link.id === replacesLinkId);
                if (!previousLink) throw new Error('Expected the active Vercel target before relinking');
                const requestKey = randomUUID();
                const nextLinkId = deriveDeploymentTargetLinkIdV1(env.environmentId, requestKey);
                const ownerAccount = await captureLazyActionAccountContext(journey.scope.serverId);
                try {
                    const relinked = await createUiDeploymentActionDeps(ownerAccount).deploymentAction!(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, {
                        serverId: journey.scope.serverId, environmentId: env.environmentId,
                        expectedRevision: current.environment.revision, requestKey, replacesLinkId,
                        expectedTargetLinkRevision: previousLink.revision,
                        role: 'runtime', targetId: 'runtime', targetKind: 'vercel', machines: [],
                        source: { kind: 'plugin', contribution: { pluginId, localId: 'runtime' } },
                        hostedProvider: { t: 'plain', v: {
                            ...provider, providerIdentity: { ...provider.providerIdentity, providerResourceId: 'prj_other' },
                            credentialPrincipal: { ...provider.credentialPrincipal, target: { kind: 'hosted', hostedCredential: credential } },
                        } },
                    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
                    expect(relinked, JSON.stringify(relinked)).toMatchObject({ ok: true, targetLinkId: nextLinkId });
                    return nextLinkId;
                } finally {
                    ownerAccount.dispose();
                }
            };
            const replacementId = await relinkTarget(targetLinkId, hostedCredential);
            const staleTarget = await deliver('after-relink', '3'.repeat(40));
            expect(staleTarget.statusCode, staleTarget.body).toBe(202);
            await deploymentWorker?.settled();
            expect(deploymentRequests).toHaveLength(6);
            const staleTargetRedelivery = await deliver('after-relink-redelivery', '3'.repeat(40));
            expect(staleTargetRedelivery.statusCode, staleTargetRedelivery.body).toBe(202);
            expect(await db.deployment.count({ where: { environmentId: env.environmentId, state: 'failed' } })).toBe(1);
            const history = await journey.inject(path + '/deployments?serverId=' + journey.scope.serverId, { headers: apiHeaders });
            expect(history.statusCode, history.body).toBe(200);
            const visible = DeploymentActionOutputSchemasV1['deployments.receipts.list'].parse(history.json());
            expect(visible).toMatchObject({ ok: true, items: expect.arrayContaining([
                expect.objectContaining({ state: 'failed', targetLinkId: replacementId }),
            ]) });
            const oldTarget = await readSet();
            await writeAccountTriggerEnabled(oldTarget, triggerId, false, accountLifetime);
            const replacementTrigger = await saveDeploymentPushTrigger({ ...config, targetLinkId: replacementId },
                trigger, 'automatic', 'main', { accountLifetime });
            expect(replacementTrigger.set.triggers.some(candidate => candidate.enabled)).toBe(true);
            const relinkedPush = await deliver('push-to-new-target', '6'.repeat(40));
            expect(relinkedPush.statusCode, relinkedPush.body).toBe(202);
            await expect.poll(readOwnReceipts).toContainEqual({ ...terminalReceipt, targetLinkId: replacementId });
            await deploymentWorker?.settled();
            expect(deploymentRequests.at(-1)).toMatchObject({ project: 'prj_other', gitSource: { sha: '6'.repeat(40) } });
            expect(deploymentRequests).toHaveLength(7);

            const { updateSavedSecretResourceInContext } = await import('../../../../../ui/sources/sync/ops/settings/savedSecretResourceOperations');
            const keyOwner = await captureLazyActionAccountContext(journey.scope.serverId);
            try {
                await expect(updateSavedSecretResourceInContext(keyOwner, {
                    resourceId: hostedCredential.resourceId, expectedRevision: hostedCredential.resourceRevision,
                    nextValue: 'vercel-fixture-replacement-token',
                })).resolves.toMatchObject({ ok: true });
            } finally {
                keyOwner.dispose();
            }
            const revokedKeyPush = await deliver('push-after-deploy-key-replacement', '7'.repeat(40));
            expect(revokedKeyPush.statusCode, revokedKeyPush.body).toBe(202);
            const readFailures = () => db.deployment.findMany({
                where: { environmentId: env.environmentId, state: 'failed' },
                select: { acceptedHostedOperation: true },
            });
            await expect.poll(readFailures).toEqual(expect.arrayContaining([
                expect.objectContaining({ acceptedHostedOperation: expect.objectContaining({ outcome: { error: 'deployment_conflict' } }) }),
                expect.objectContaining({ acceptedHostedOperation: expect.objectContaining({ outcome: { error: 'broker_credential_replaced' } }) }),
            ]));
            await deploymentWorker?.settled();
            const revokedKeyRedelivery = await deliver('replaced-key-redelivery', '7'.repeat(40));
            expect(revokedKeyRedelivery.statusCode, revokedKeyRedelivery.body).toBe(202);
            expect(await db.deployment.count({
                where: { environmentId: env.environmentId, state: 'failed' },
            })).toBe(2);
            expect(deploymentRequests).toHaveLength(7);

            // The new key must be authorized on the target before the person re-signs the trigger.
            const refreshedTargetId = await relinkTarget(replacementId, { ...hostedCredential, resourceRevision: 2 });
            const replacementSet = replacementTrigger.set;
            const replacementTriggerId = replacementSet.triggers.find(candidate => candidate.enabled)?.id;
            if (!replacementTriggerId) throw new Error('Expected an enabled trigger linked to the replacement project');
            const refreshStart = journey.homeStatuses.length;
            const refreshedTrigger = await updateWorkflowTrigger({
                automationId: replacementSet.automationId, triggerId: replacementTriggerId, expectedRevision: replacementSet.revision,
                patch: { deployment: { branch: 'main', brokerManaged: true } },
            }, { accountLifetime }).catch((cause) => {
                throw new Error(`The App trigger update failed after ${JSON.stringify(journey.homeStatuses.slice(refreshStart))}`, { cause });
            });
            expect(refreshedTrigger).toMatchObject({ set: { triggers: expect.arrayContaining([
                expect.objectContaining({ id: replacementTriggerId, enabled: true }),
            ]) } });
            const renewedKeyPush = await deliver('push-after-trigger-save', '8'.repeat(40));
            expect(renewedKeyPush.statusCode, renewedKeyPush.body).toBe(202);
            await expect.poll(readOwnReceipts).toContainEqual({ ...terminalReceipt, targetLinkId: refreshedTargetId });
            await deploymentWorker?.settled();
            expect(deploymentRequests.at(-1)).toMatchObject({ project: 'prj_other', gitSource: { sha: '8'.repeat(40) } });

            const stored = await db.pluginWebhookRoute.findUnique({ where: { opaqueRouteId: route } });
            expect(JSON.stringify(stored)).not.toContain(app.keys.webhookSecret);
            expect(JSON.stringify(stored)).not.toContain(oldWebhookSecret);

            const askSet = await updateWorkflowTrigger({
                automationId: replacementSet.automationId, triggerId: replacementTriggerId, expectedRevision: refreshedTrigger.set.revision,
                patch: { deployment: { branch: 'main', brokerManaged: true }, actionApproval: 'ask' },
            }, { accountLifetime });
            expect(askSet.set.context?.actionAsks).toContain(replacementTriggerId);
            const { decodeArtifactKindV1, readArtifactKindFromHintV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
            const approvalIds = async () => (await db.artifact.findMany({
                where: { accountId: journey.accountId }, select: { id: true, kind: true },
            })).filter(row => readArtifactKindFromHintV1(decodeArtifactKindV1(row.kind).kindHint) === APPROVAL_ARTIFACT_KINDS_V1.builtIn).map(row => row.id);
            const beforeAsk = new Set(await approvalIds());
            const asks = await Promise.all([deliver('ask-commit', '9'.repeat(40)), deliver('ask-redelivery', '9'.repeat(40))]);
            for (const response of asks) expect(response.statusCode, response.body).toBe(202);
            const open = (await approvalIds()).filter(id => !beforeAsk.has(id));
            expect(open).toHaveLength(1);
            await deploymentWorker?.settled();
            expect(deploymentRequests).toHaveLength(8);

            const { createDefaultActionExecutor } = await import('../../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
            const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => journey.scope.serverId });
            const decide = (artifactId: string, decision: 'approve' | 'reject') =>
                executor.execute('approval.request.decide', { artifactId, decision }, {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: journey.scope.serverId,
                });
            const approved = await decide(open[0]!, 'approve');
            expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
            await expect.poll(async () => {
                const accepted = await db.deployment.findFirst({ where: { environmentId: env.environmentId, requestKey: open[0]! },
                    select: { state: true, acceptedHostedOperation: true } });
                const operation = accepted?.acceptedHostedOperation as { outcome?: unknown } | null;
                return { state: accepted?.state, outcome: operation?.outcome };
            }).toMatchObject({ state: 'succeeded' });
            await deploymentWorker?.settled();
            expect(deploymentRequests).toHaveLength(9);
            expect(deploymentRequests.at(-1)).toMatchObject({ project: 'prj_other', gitSource: { sha: '9'.repeat(40) } });

            const askFor = async (label: string, commit: string) => {
                const before = new Set(await approvalIds());
                const response = await deliver(label, commit.repeat(40));
                expect(response.statusCode, response.body).toBe(202);
                const requests = (await approvalIds()).filter(id => !before.has(id));
                expect(requests).toHaveLength(1);
                return requests[0]!;
            };
            const sameAccountOtherDevice = await askFor('other-device-commit', 'a');
            const { plainInstalledBrokerSignerKey } = await import('../../../../../ui/sources/sync/ops/actions/plainInstalledBrokerSigner');
            const signerKey = await plainInstalledBrokerSignerKey(journey.homeId, journey.accountId);
            const originalDevice = Reflect.get(globalThis, '__TAURI_INTERNALS__') as ReturnType<typeof createDesktopSecureStorageBoundary>;
            const secondDevice = createDesktopSecureStorageBoundary();
            for (const [key, value] of originalDevice.values) {
                if (key !== signerKey) secondDevice.values.set(key, value);
            }
            expect(originalDevice.values.has(signerKey)).toBe(true);
            vi.stubGlobal('__TAURI_INTERNALS__', secondDevice);
            try {
                const missingSigner = await decide(sameAccountOtherDevice, 'approve');
                expect(missingSigner, JSON.stringify(missingSigner)).toMatchObject({
                    ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'broker_signer_unavailable' } },
                });
            } finally {
                vi.stubGlobal('__TAURI_INTERNALS__', originalDevice);
            }
            const staleCredentialAsk = await askFor('old-credential-commit', 'b');
            const staleLinkAsk = await askFor('old-link-commit', 'c');
            const decline = await askFor('decline-commit', 'd');
            const approveAfterOff = await askFor('off-approval-commit', 'e');
            const secondKeyOwner = await captureLazyActionAccountContext(journey.scope.serverId);
            try {
                await expect(updateSavedSecretResourceInContext(secondKeyOwner, {
                    resourceId: hostedCredential.resourceId, expectedRevision: 2, nextValue: 'vercel-fixture-third-token',
                })).resolves.toMatchObject({ ok: true });
            } finally {
                secondKeyOwner.dispose();
            }
            const replacedKey = await decide(staleCredentialAsk, 'approve');
            expect(replacedKey, JSON.stringify(replacedKey)).toMatchObject({
                ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'broker_credential_replaced' } },
            });
            const latestTargetId = await relinkTarget(refreshedTargetId, { ...hostedCredential, resourceRevision: 3 });
            const replacedLink = await decide(staleLinkAsk, 'approve');
            expect(replacedLink, JSON.stringify(replacedLink)).toMatchObject({
                ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'deployment_conflict' } },
            });
            const beforeOff = await approvalIds();
            await writeAccountTriggerEnabled(askSet.set, replacementTriggerId, false, accountLifetime);
            const offPush = await deliver('off-commit', 'f'.repeat(40));
            expect(offPush.statusCode, offPush.body).toBe(202);
            expect(await approvalIds()).toEqual(beforeOff);
            const offApproval = await decide(approveAfterOff, 'approve');
            expect(offApproval, JSON.stringify(offApproval)).toMatchObject({
                ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'deployment_conflict' } },
            });
            expect(await decide(decline, 'reject')).toMatchObject({ ok: true, result: { status: 'rejected' } });

            const addedAsk = await saveDeploymentPushTrigger({ ...config, targetLinkId: latestTargetId }, trigger, 'ask', 'main', { accountLifetime });
            const addedAskTrigger = addedAsk.set.triggers.find(candidate => candidate.enabled);
            expect(addedAsk.set.context?.actionAsks).toContain(addedAskTrigger?.id);
            if (!addedAskTrigger) throw new Error('Expected the saved Ask trigger');
            const approveAfterDelete = await askFor('deleted-trigger-approval', '1');
            const declineAfterDelete = await askFor('deleted-trigger-decline', '2');
            await removeWorkflowTrigger({ automationId: addedAsk.set.automationId, triggerId: addedAskTrigger.id,
                expectedRevision: addedAskTrigger.revision }, { accountLifetime });
            const beforeDeleted = await approvalIds();
            const deletedPush = await deliver('deleted-trigger-push', '3'.repeat(40));
            expect(deletedPush.statusCode, deletedPush.body).toBe(202);
            expect(await approvalIds()).toEqual(beforeDeleted);
            expect(await decide(approveAfterDelete, 'approve')).toMatchObject({
                ok: true, result: { status: 'failed', execution: { ok: false, errorCode: 'deployment_conflict' } },
            });
            expect(await decide(declineAfterDelete, 'reject')).toMatchObject({ ok: true, result: { status: 'rejected' } });
            await deploymentWorker?.settled();
            expect(deploymentRequests).toHaveLength(9);
        } finally {
            disposeExecutorLoader();
        }
    } finally {
        if (change === 'save signed push trigger again') vi.useRealTimers();
        await deploymentWorker?.stop();
        await journey.close();
    }
    expect(deploymentRequests).toHaveLength(9);
}, 240_000);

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
        await expectKeysReplaced(journey, registration, app, true);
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
