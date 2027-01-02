import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, resolve } from 'node:path';
import { PLUGIN_MANIFEST as githubManifest } from '../../../../packages/plugins/scm-github/src/manifest';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { reloadConfiguration } from '@/configuration';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN, startRequesterAccountMcpSession } from '@/agent/runtime/session/loop/requesterAccountMcpSession.composed.testkit';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { encodeBase64, DeploymentTransitionInputV1Schema } from '@happier-dev/protocol';
import { DeploymentPlatformContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { encodePlainArtifactStoredContent, decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry, resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createCommittedContributedActionInvoker, createCommittedContributedActionSchemaReader, listRuntimeContributedActionDefinitions }
    from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import * as installationStore from '@/daemon/identity/store';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';

import * as vercel from '../../../../packages/plugins/deploy-vercel/src/index';
import { PLUGIN_MANIFEST as vercelAccountManifest } from '../../../../packages/plugins/machine-vercel/src/manifest';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

// Only Home persistence and provider HTTP are replaced. The actual Vercel
// Account artifact, role admission, reviewed child and transition writer stay real.
vi.mock('undici', async importOriginal => ({
    ...await importOriginal<typeof import('undici')>(),
    fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args),
}));
vi.mock('socket.io-client', async importOriginal => {
    const actual = await importOriginal<typeof import('socket.io-client')>();
    const { createApiSessionSocketStub } = await import('@/testkit/backends/apiSessionSocketHarness');
    return { ...actual, io: () => createApiSessionSocketStub() };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// QA cli75: a rev2 running receipt must converge after finite provider observation.
const receiptCases = [
    { scenario: 'READY', title: 'settles the retained Vercel receipt from READY' },
    { scenario: 'provider stopped', title: 'Stops the exact Vercel deployment after a saved variable advances the Link' },
    { scenario: 'provider already live', title: 'Reports the exact live Vercel deployment when Stop is too late' },
    { scenario: 'ERROR', title: 'settles the retained Vercel receipt from ERROR' },
    { scenario: 'status access revoked', title: 'stops following a Vercel receipt when the provider refuses its status read' },
    { scenario: 'rollback queued status access revoked', title: 'settles a queued Vercel rollback receipt to outcome_unknown when the provider refuses its status read' },
    { scenario: 'rollback running status access revoked', title: 'settles a running Vercel rollback receipt to outcome_unknown when the provider refuses its status read' },
    { scenario: 'scope refusal', title: 'says that the Vercel key has no access to the Team when Deploy is refused' },
    { scenario: 'catch-up failed', title: 'lets Vercel settle the first Deploy after Home catch-up fails and a second Deploy is requested' },
    { scenario: 'status unavailable', title: 'retains an in-progress Vercel receipt when the provider status service is unavailable' },
    { scenario: 'host read unavailable', title: 'retains an in-progress Vercel receipt when host admission environment read is unavailable' },
    { scenario: 'cancelled while provider finished', title: 'settles a late Stop from the exact provider receipt after the Link revision advances' },
    { scenario: 'concurrent observer', title: 'returns the settled Vercel receipt when another observer activates it during the provider read' },
    { scenario: 'exact SHA', title: 'prepares an exact-SHA Vercel deploy without Compose' },
    { scenario: 'Session GitHub HEAD', title: 'prepares Vercel from native GitHub HEAD through its retained Session MCP' },
] as const;

async function runReceiptCase(scenario: typeof receiptCases[number]['scenario']) {
    const providerStop = scenario === 'provider stopped' || scenario === 'provider already live';
    const sessionHead = scenario === 'Session GitHub HEAD';
    const scopeRefusal = scenario === 'scope refusal';
    const catchUpFailed = scenario === 'catch-up failed';
    const stopped = scenario === 'cancelled while provider finished';
    const readyState = scenario === 'exact SHA' || sessionHead || stopped || scenario === 'concurrent observer' ? 'READY' : scenario;
    const accountId = 'owner', origin = 'https://platform-home.test', serverId = 'srv_vercel_receipt_home';
    const providerAccountId = 'team_reviewed', projectId = 'prj_reviewed', sha = 'f'.repeat(40);
    const app = fastify();
    const homeFeatures = registerAccountHomeHttp(app, { accountId, serverId });
    // The containing runtime admits the portable Home from its authenticated
    // features, just as SessionClient.getServerIdentityId does in production.
    const serverIdentityId = readServerIdentityIdFromFeaturesSnapshot({ status: 'ready', provenance: 'authenticated', features: homeFeatures });
    if (!serverIdentityId) throw new Error('Expected the admitted Vercel fixture Home');
    const authored = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
        manifest: vercel.manifest,
        projectRoot: resolve(import.meta.dirname, '../../../../packages/plugins/deploy-vercel'),
        entryPath: resolve(import.meta.dirname, '../../../../packages/plugins/deploy-vercel/src/accountRuntime.ts'),
        manifestExport: null,
    }, ...(sessionHead ? { additional: [{ manifest: githubManifest,
        projectRoot: resolve(import.meta.dirname, '../../../../packages/plugins/scm-github'),
        entryPath: resolve(import.meta.dirname, '../../../../packages/plugins/scm-github/src/accountRuntime.ts'),
        artifactId: 'github-account-runtime', activateExport: 'activate', manifestExport: null }] } : {}) });
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 7,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`, encryption: null };
    const installation = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(83));
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
        installationId: 'installation-a', createdAt: 1, publicKey: encodeBase64(installation.publicKey, 'base64url'),
        privateKey: encodeBase64(installation.secretKey, 'base64url') });
    const environment = createDeploymentEnvironmentDetailV1();
    environment.environment.serverId = serverIdentityId;
    environment.environment.owner = { kind: 'account', accountId };
    delete environment.environment.buildMachineId;
    environment.content.definition = { kind: 'repository', ref: 'main', ...(scenario === 'exact SHA' || sessionHead ? {} : { compose: { path: 'compose.yaml', profiles: [], services: [] } }) };
    const sourceIntent = { kind: 'repository' as const, projectSourceId: environment.environment.projectSourceId,
        sourceRevision: 1, sha, compose: environment.content.definition.compose };
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'example/app' };
    const row = environment.targetLinks[0]!;
    row.targetLink.source = { kind: 'plugin', contribution: { pluginId: vercel.manifest.id, localId: 'runtime' } };
    row.targetLink.targetKind = 'vercel';
    row.targetLink.createdByAccountId = accountId;
    row.targetLink.machines = []; row.targetLink.members = [];
    const descriptor = vercelAccountManifest.contributes.connectedAccountDescriptors?.[0];
    if (!descriptor) throw new Error('Vercel Account declaration required');
    const service = { pluginId: vercelAccountManifest.id, localId: descriptor.id };
    const credentialRef = { service, accountId: 'connected-original' };
    row.content = { credentialPrincipal: { kind: 'account', accountId,
        purpose: { consumer: { pluginId: vercel.manifest.id, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
        target: { kind: 'account', account: credentialRef } },
        providerIdentity: { providerAccountId, providerResourceId: projectId, providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, repositoryAccess: { status: 'ready', repository },
        preparedNative: { projectName: 'app', gitSource: { type: 'github', repoId: '123' } } };
    const seed = (id: string, kind: string, content: unknown) => authored.artifacts.seed(id,
        encodePlainArtifactStoredContent({ kind, title: 'Preview' }),
        encodePlainArtifactStoredContent({ body: JSON.stringify(content) }));
    seed(environment.environment.contentArtifactId, 'deployment-environment.v1', environment.content);
    seed(row.targetLink.contentArtifactId, 'deployment-target-link.v1', row.content);
    const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: credentialRef, status: 'connected',
        authenticationModeId: descriptor.authentication.defaultModeId, revisionSemantics: 'revisioned', credentialRevision,
        configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null,
        displayName: 'Original Vercel', scopes: [] });
    const materializations: unknown[] = [];
    const purposeOwner = createConnectedAccountPurposeBindingOwner({ credentialOwnerAccountId: accountId,
        store: { read: async () => ({ v: 1, bindings: [] }), update: async () => { throw new Error('No preference writes'); },
            subscribe: () => ({ dispose() {} }) },
        selectTarget: async () => { throw new Error('Deployment must not reopen Account selection'); },
        resolveTarget: createPurposeTargetResolver({ available: true,
            resolveService: async () => ({ service, authentication: descriptor.authentication }), listAccounts: async () => [profile] }),
        resolveCredentialRevision: async () => credentialRevision,
        materializeAccount: async request => { materializations.push(request.account);
            request.credentialRevisionBasis?.captureCredentialRevision(credentialRevision);
            if (request.request.kind === 'environment') {
                request.observeMaterializationPublicValues?.([providerAccountId]);
                return { kind: 'environment', env: { VERCEL_TEAM_ID: providerAccountId } };
            }
            return { kind: 'httpHeaders', headers: { authorization: 'Bearer preview-fixture-secret' } }; },
        projectTargetAccounts: async () => [], assertTargetAccountMaterializable: async () => undefined,
    });
    const providerRequests: { method: string; path: string; body: unknown }[] = [];
    const trafficRead = { method: 'GET', path: `/v9/projects/${projectId}`, body: null };
    const deploymentRead = { method: 'GET', path: '/v13/deployments/dpl_reviewed', body: null };
    let settleConcurrentObservation: (() => void) | undefined;
    let crashedAfterSettlement = false;
    let providerReady = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const parsed = new URL(String(url));
        if (parsed.origin === origin) {
            const response = await app.inject({ method: (init?.method ?? 'GET') as 'GET' | 'POST',
                url: parsed.pathname + parsed.search, headers: Object.fromEntries(new Headers(init?.headers)),
                ...(init?.body ? { payload: await new Response(init.body).text() } : {}) });
            return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
        }
        if (sessionHead && parsed.origin === 'https://api.github.com') {
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer session-native-github-secret');
            return Response.json(parsed.pathname.endsWith('/commits/main') ? { sha }
                : { full_name: repository.repository, default_branch: 'main' });
        }
        expect(parsed.origin).toBe('https://api.vercel.com');
        expect(parsed.searchParams.get('teamId')).toBe(providerAccountId);
        expect(new Headers(init?.headers).get('authorization') === 'Bearer preview-fixture-secret').toBe(true);
        providerRequests.push({ method: init?.method ?? 'GET', path: parsed.pathname, body: null });
        const settle = settleConcurrentObservation;
        settleConcurrentObservation = undefined;
        settle?.();
        if (scopeRefusal && init?.method === 'POST') {
            return Response.json({ error: { code: 'forbidden', message: 'Not authorized for this resource under scope' } }, { status: 403 });
        }
        if (scenario === 'status access revoked'
            || scenario === 'rollback queued status access revoked'
            || scenario === 'rollback running status access revoked') {
            return Response.json({ error: { code: 'forbidden', message: 'Permission revoked' } }, { status: 403 });
        }
        if (scenario === 'status unavailable') {
            return Response.json({ error: { code: 'unavailable', message: 'Service unavailable' } }, { status: 503 });
        }
        if ((init?.method ?? 'GET') === trafficRead.method && parsed.pathname === trafficRead.path) {
            expect(parsed.searchParams.get('rollbackInfo')).toBe('true');
            const serving = scenario === 'provider already live' || (catchUpFailed ? providerReady : readyState === 'READY');
            return Response.json({ id: projectId, accountId: providerAccountId,
                ...(serving ? { targets: { production: { id: 'dpl_reviewed', aliasAssigned: true } } } : {}) });
        }
        if (scenario === 'provider already live' && init?.method === 'PATCH') {
            return Response.json({ error: { code: 'bad_request', message: 'Already terminal' } }, { status: 400 });
        }
        if (providerStop) return Response.json({ id: 'dpl_reviewed', projectId,
            readyState: scenario === 'provider stopped' ? 'CANCELED' : 'READY' });
        if (catchUpFailed) return Response.json({ id: 'dpl_reviewed', projectId, readyState: providerReady ? 'READY' : 'BUILDING' });
        return Response.json({ id: 'dpl_reviewed', projectId, readyState: crashedAfterSettlement ? 'ERROR' : readyState,
            ...(readyState === 'ERROR' ? { errorCode: 'NOW_SANDBOX_WORKER_ROOTDIR_NOT_EXIST',
                errorMessage: 'provider-private-output-must-not-escape' } : {}) });
    });
    const rollbackStatusRefused = scenario === 'rollback queued status access revoked' || scenario === 'rollback running status access revoked';
    let receipt = createDeploymentReceiptHeaderV1({ id: 'preview-receipt', environmentId: environment.environment.id,
        targetLinkId: row.targetLink.id, requestKey: 'reviewed-preview', actionOperationId: 'preview-operation', requestedByAccountId: accountId,
        ...(rollbackStatusRefused ? { operation: 'rollback' as const } : {}),
        state: scenario === 'rollback queued status access revoked' ? 'queued' : 'running', revision: 2, requestedAtMs: 0,
        ...(scenario === 'rollback queued status access revoked' ? { startedAtMs: undefined } : { startedAtMs: 1 }), settledAtMs: undefined,
        acceptedExecution: { v: 1, controller: { machineId: 'machine-a', installationId: 'installation-a' } } });
    const transitions: unknown[] = [];
    let deployAdmitted = false;
    let observeStarted = false;
    let observeEnvironmentReads = 0;
    let rejectedCatchUp = false;
    app.get('/v1/projects/sources/:sourceId', async () => ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true,
        source: { id: sourceIntent.projectSourceId, revision: 1, name: 'App', owner: { kind: 'account', accountId },
            audience: [], createdByAccountId: accountId, repository: { protocol: 'https',
                provider: { id: sessionHead ? `${githubManifest.id}/github` : 'github', kind: 'github', displayName: 'GitHub', baseUrl: repository.deployment },
                repository: { nameWithOwner: repository.repository, cloneUrl: 'https://github.com/example/app.git' } } } }));
    app.get('/v1/deployments/environments/:environmentId', async (request, reply) => {
        if ((request.query as { projection?: string }).projection === 'approvalScope') {
            const { id, projectSourceId, purpose } = environment.environment;
            return { ok: true, environment: { id, projectSourceId, purpose } };
        }
        if (scenario === 'host read unavailable' && observeStarted && ++observeEnvironmentReads > 1) {
            return reply.code(404).send({ ok: false, error: 'deployment_unavailable' });
        }
        return { ok: true, environment: environment.environment, secretScope: environment.secretScope, targetLinks: [row.targetLink] };
    });
    app.get('/v1/deployments/receipts/:deploymentId', async (_request, reply) => {
        if (catchUpFailed && deployAdmitted && receipt.state === 'running' && !rejectedCatchUp) {
            rejectedCatchUp = true;
            return reply.code(503).send({ ok: false, error: 'deployment_unavailable' });
        }
        return { ok: true, deployment: receipt };
    });
    app.get('/v1/deployments/environments/:environmentId/deployments', async request => ({ ok: true,
        items: ((scopeRefusal || catchUpFailed) && !deployAdmitted) || ((request.query as { inProgressOnly?: string }).inProgressOnly === 'true'
            && (receipt.state === 'failed' || receipt.state === 'succeeded')) ? [] : [receipt], nextCursor: null }));
    if (scopeRefusal || catchUpFailed) app.post('/v1/deployments/environments/:environmentId/deploy', async (request, reply) => {
        const body = request.body as { contentArtifactId: string; requestKey: string; actionOperationId: string };
        if (deployAdmitted && receipt.state === 'running') return reply.code(409).send({ ok: false, error: 'deployment_in_progress',
            deploymentId: receipt.id, href: `/deployments/${receipt.id}` });
        expect(deployAdmitted).toBe(false);
        deployAdmitted = true;
        receipt = createDeploymentReceiptHeaderV1({ ...receipt, actionOperationId: body.actionOperationId,
            contentArtifactId: body.contentArtifactId, requestKey: body.requestKey, state: 'queued', revision: 1,
            startedAtMs: undefined, settledAtMs: undefined });
        return { ok: true, environmentId: receipt.environmentId, revision: environment.environment.revision,
            deploymentId: receipt.id, deploymentRevision: receipt.revision, state: receipt.state };
    });
    app.post('/v1/deployments/environments/:environmentId/deployments/:deploymentId/transitions', async (request, reply) => {
        if (providerStop && (request.body as { kind?: string }).kind === 'cancel') {
            if (receipt.cancelRequestedAtMs === undefined) {
                receipt = { ...receipt, state: 'outcome_unknown', revision: receipt.revision + 1, cancelRequestedAtMs: 2 };
                reply.header('x-happier-deployment-stop-accepted', '1');
            }
            return { ok: true, environmentId: receipt.environmentId, revision: 1,
                deploymentId: receipt.id, deploymentRevision: receipt.revision, state: receipt.state };
        }
        const body = DeploymentTransitionInputV1Schema.parse(request.body);
        transitions.push(body);
        if (catchUpFailed && !body.contentUpdate) {
            receipt = { ...receipt, state: body.state, revision: receipt.revision + 1 };
            return { ok: true, environmentId: receipt.environmentId, revision: 1,
                deploymentId: receipt.id, deploymentRevision: receipt.revision, state: receipt.state };
        }
        // Home already accepts an identical settled state before checking the
        // old receipt/TargetLink revisions (transitionDeploymentInTx).
        if (receipt.state === body.state && receipt.state === 'succeeded') return {
            ok: true, environmentId: receipt.environmentId, revision: 1,
            deploymentId: receipt.id, deploymentRevision: receipt.revision, state: receipt.state,
        };
        const stored = authored.artifacts.read(body.contentArtifactId);
        if (!stored || !body.contentUpdate) throw new Error('Expected the admitted receipt update');
        authored.artifacts.seed(body.contentArtifactId, body.contentUpdate.header ?? stored.header, body.contentUpdate.body ?? stored.body);
        receipt = { ...receipt, state: body.state, revision: receipt.revision + 1,
            ...((body.state === 'failed' || body.state === 'succeeded') ? { settledAtMs: 2 } : {}) };
        return { ok: true, environmentId: receipt.environmentId, revision: 1,
            deploymentId: receipt.id, deploymentRevision: receipt.revision, state: receipt.state };
    });
    if (sessionHead) {
        app.get('/v1/account/entity-rows/connected-accounts/purposes', async () => ({ status: 'present', revision: 1,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } }));
    }
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    const mounted = await createAuthoredAdmittedPluginRuntimeFixture({
        runtimeOptions: { connectedAccounts: purposeOwner, actionFormConnectedAccounts: purposeOwner,
            accountExecution: { credentials, serverUrl: origin, serverId, serverIdentityId, machineId: 'machine-a', isCurrent: async () => true },
            resolveCurrentMachineId: () => 'machine-a' },
        plugins: [{ manifest: vercel.manifest, files: { [vercel.manifest.entrypoints!.daemon!]: 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: vercel.activate }) },
            ...(sessionHead ? [{ manifest: githubManifest, files: { [githubManifest.entrypoints!.daemon!]: 'export function activate() {}' } }] : [])],
        resolveContributes: async happyHomeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
            loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' })),
    });
    let sourceSession: Awaited<ReturnType<typeof startRequesterAccountMcpSession>> | undefined;
    let githubRuntime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    let githubHome: string | undefined;
    const sessionEnv = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
    try {
        if (sessionHead) {
            githubHome = await mkdtemp(resolve(tmpdir(), 'vercel-session-github-'));
            sessionEnv.patch({ HAPPIER_HOME_DIR: githubHome });
            reloadConfiguration();
            const executableDirectory = resolve(githubHome, 'bin');
            await writeExecutableShim({ dir: executableDirectory, fileName: process.platform === 'win32' ? 'gh.cmd' : 'gh',
                contents: process.platform === 'win32' ? '@echo off\r\necho session-native-github-secret\r\n'
                    : '#!/bin/sh\nprintf \'%s\\n\' \'session-native-github-secret\'\n' });
            sessionEnv.patch({ PATH: `${executableDirectory}${delimiter}${process.env.PATH ?? ''}` });
            githubRuntime = await createAuthoredAdmittedPluginRuntimeFixture({
                happyHomeDir: githubHome,
                controller: pluginReloadController,
                plugins: [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN],
                coldStart: true,
                resolveContributes: happyHomeDir => resolveMergedContributionRegistry({
                    happyHomeDir,
                    pluginIds: [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN.manifest.id, githubManifest.id],
                }),
            });
            await runWithServerHttpBaseUrl({ serverId, serverApiUrl: origin }, () => ensureCliActionPolicySettings(credentials, origin));
            const snapshot = getActiveAccountSettingsSnapshot();
            if (!snapshot) throw new Error('Expected Vercel Session requester policy');
            sourceSession = await startRequesterAccountMcpSession({ credentials, snapshot, serverId, homeServerIdentityId: serverIdentityId,
                serverHttpBaseUrl: origin, accountId, machineId: 'machine-a', installationId: 'installation-a',
                sessionId: 'vercel-github-head-session', happyHomeDir: githubHome, pluginRuntimeRegistryLease: githubRuntime.lease });
        }
        const identityOwner = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => serverIdentityId,
            resolveHostIdentity: async () => ({ machineId: 'machine-a', installationId: 'installation-a', custodianAccountId: accountId }) });
        const operations = createHostActionOperationRuntime({ machineId: 'machine-a', resolveAccountId: async () => accountId });
        const deps = createDaemonDeploymentActionDeps({ credentials, serverId, serverHttpBaseUrl: origin, machineId: 'machine-a',
            ...(catchUpFailed ? { readOperation: (operationId: string, context: ActionExecutorContext) =>
                operations.readRestorePreparation({ operationId, context }) } : {}),
            resolveRequesterIdentity: async context => {
                const requester = await identityOwner.resolveActionRequester!(context);
                try { return requester.identity; } finally { await requester.dispose(); }
            },
            ...(sourceSession ? { executeSourceReadAction: sourceSession.executeSourceReadAction } : {}),
            runtime: { async acquire() { throw new Error('Provider Git deployment must not acquire native runtime'); } },
            acquirePluginRuntimeRegistryLease: () => mounted.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => mounted.registry }) });
        const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId,
            actionCaller: { kind: 'host' }, serverId, serverIdentityId,
            machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId: 'machine-a',
                installationId: 'installation-a', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true,
            actionsSettings: normalizeActionsSettingsV1(undefined), presentUserConfirmation: { actionId: 'deployments.deploy' },
            operationAcceptance: { operationId: 'preview-operation', accept() {} } };
        if (scenario === 'exact SHA' || sessionHead) {
            const prepared = await deps.prepareDeploymentAction({ actionId: 'deployments.deploy', input: {
                serverId, environmentId: environment.environment.id, targetLinkId: row.targetLink.id,
                requestKey: 'replay147-vercel-exact-deploy', ...(sessionHead ? {} : { sha: '9275dfbb315739d0ccb463075ab8d2b4966b08fc' }) }, context });
            expect(prepared, JSON.stringify(prepared)).toMatchObject({ input: { serverId,
                environmentId: environment.environment.id, targetLinkId: row.targetLink.id },
                preview: { sourceMethod: 'gitIntegration', sourceIntent: {
                    kind: 'repository', sha: sessionHead ? sha : '9275dfbb315739d0ccb463075ab8d2b4966b08fc' } } });
            if ('preview' in prepared) expect(prepared.preview).not.toHaveProperty('sourceIntent.compose');
            expect(providerRequests).toEqual([]);
            return;
        }
        const candidate = await deps.prepareDeployCandidate({ environmentId: environment.environment.id,
            requestKey: 'reviewed-preview', sourceIntent, sourceMethod: 'gitIntegration', context });
        expect(candidate, JSON.stringify(candidate)).toMatchObject({ ok: true,
            content: { sourceIntent, platform: { preparedNative: row.content.preparedNative } } });
        if (!candidate.ok) throw new Error(candidate.errorCode);
        const list: NonNullable<import('@happier-dev/protocol').ActionExecutorDeps['listContributedActionDefinitions']> =
            selection => listRuntimeContributedActionDefinitions(mounted.registry, selection);
        const invoke = createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: async () => {
            const lease = mounted.controller.tryAcquireRuntimeRegistry();
            if (!lease) throw new Error('Fixture registry unavailable');
            return lease;
        } });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...deps,
            listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
            invokeContributedAction: invoke });
        if (catchUpFailed) {
            const deploy = (input: typeof candidate.input) => operations.observeExecution({ actionId: 'deployments.deploy', input,
                execute: operationContext => executor.execute('deployments.deploy', input, { ...context, ...operationContext }) });
            expect(await deploy(candidate.input)).toMatchObject({ ok: true, result: { kind: 'pending' } });
            const first = await operations.runner.waitForTerminal({ accountId, machineId: 'machine-a' }, receipt.actionOperationId);
            expect(first).toMatchObject({ state: 'failed' });
            expect(rejectedCatchUp).toBe(true);
            expect(receipt.state).toBe('running');
            const next = await deps.prepareDeployCandidate({ environmentId: environment.environment.id,
                requestKey: 'next-preview', sourceIntent, sourceMethod: 'gitIntegration', context });
            if (!next.ok) throw new Error(next.errorCode);
            const second = await deploy(next.input);
            expect(second, JSON.stringify(second)).toMatchObject({ ok: false, errorCode: 'deployment_in_progress' });
            expect(receipt.state).toBe('running');
            providerReady = true;
            const observed = await executor.execute('deployments.receipts.observe', {
                serverId, environmentId: environment.environment.id, deploymentId: receipt.id,
            }, context);
            expect(observed, JSON.stringify(observed)).toMatchObject({ ok: true, result: { deploymentId: receipt.id, state: 'succeeded' } });
            expect(receipt.state).toBe('succeeded');
            expect(providerRequests).toEqual([trafficRead, { method: 'POST', path: '/v13/deployments', body: null },
                deploymentRead, trafficRead]);
            return;
        }
        if (scopeRefusal) {
            const result = await executor.execute('deployments.deploy', candidate.input, context);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'vercel_permissions_update_required',
                failureCause: { errorCode: 'forbidden', httpStatus: 403 },
                details: { failure: { remedy: 'Your connected Vercel key has no access to this Team. Reconnect Vercel and include this Team.' } } });
            expect(receipt.state).toBe('failed');
            expect(providerRequests).toEqual([trafficRead, { method: 'POST', path: '/v13/deployments', body: null }]);
            return;
        }
        receipt = { ...receipt, contentArtifactId: candidate.input.contentArtifactId };
        seed(receipt.contentArtifactId, 'deployment-receipt.v1', { ...candidate.content,
            platform: { ...candidate.content.platform, observation: { v: 1, state: 'running',
                providerDeploymentId: 'dpl_reviewed', observedAtMs: 1 } } });
        if (scenario === 'provider stopped') {
            // Home advances the live Link on a variable save. The running receipt keeps its original revision.
            row.targetLink = { ...row.targetLink, revision: row.targetLink.revision + 1 };
        }
        if (stopped) {
            receipt = { ...receipt, state: 'outcome_unknown', revision: 3, cancelRequestedAtMs: 2 };
            row.targetLink = { ...row.targetLink, revision: row.targetLink.revision + 1 };
        }
        const settledRevision = receipt.revision + 1;
        if (scenario === 'concurrent observer') settleConcurrentObservation = () => {
            // The provider response overlaps the Home boundary's other observer,
            // which has committed this receipt and advanced its serving Link.
            receipt = { ...receipt, state: 'succeeded', revision: 3, settledAtMs: 2 };
            row.targetLink = { ...row.targetLink, revision: row.targetLink.revision + 1,
                activeDeploymentId: receipt.id, state: 'deployed' };
            seed(receipt.contentArtifactId, 'deployment-receipt.v1', { ...candidate.content,
                platform: { ...candidate.content.platform, observation: { v: 1, state: 'succeeded',
                    providerDeploymentId: 'dpl_reviewed', observedAtMs: 2 } } });
        };
        const input = { serverId, environmentId: environment.environment.id, deploymentId: receipt.id };
        if (providerStop) {
            const outcome = await executor.execute('deployments.cancel', { ...input, expectedReceiptRevision: receipt.revision }, {
                ...context, presentUserConfirmation: { actionId: 'deployments.cancel' },
            });
            expect(providerRequests, JSON.stringify({ outcome, receipt, transitions })).toEqual([{ method: 'PATCH', path: '/v12/deployments/dpl_reviewed/cancel', body: null },
                ...(scenario === 'provider already live' ? [deploymentRead, trafficRead] : [])]);
            const state = scenario === 'provider stopped' ? 'cancelled' : 'succeeded';
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true, result: {
                deploymentId: receipt.id, deploymentRevision: 4, state } });
            expect(receipt).toMatchObject({ revision: 4, state, cancelRequestedAtMs: 2 });
            const nativeRequestCount = providerRequests.length;
            const replay = await executor.execute('deployments.cancel', { ...input, expectedReceiptRevision: 2 }, {
                ...context, presentUserConfirmation: { actionId: 'deployments.cancel' },
            });
            expect(replay).toEqual(outcome);
            expect(providerRequests).toHaveLength(nativeRequestCount);
            return;
        }
        observeStarted = true;
        const observed = await executor.execute('deployments.receipts.observe', input, context);
        if (scenario === 'host read unavailable') {
            expect(observed).toMatchObject({ ok: false, errorCode: 'deployment_unavailable' });
            expect(receipt).toMatchObject({ state: 'running', revision: 2 });
            expect(transitions).toHaveLength(0);
            expect(providerRequests).toHaveLength(0);
            return;
        }
        if (scenario === 'status unavailable') {
            expect(observed).toMatchObject({ ok: false, errorCode: 'provider_request_failed' });
            expect(receipt).toMatchObject({ state: 'running', revision: 2 });
            expect(transitions).toHaveLength(0);
            expect(providerRequests).toHaveLength(1);
            return;
        }
        const statusRefused = scenario === 'status access revoked' || rollbackStatusRefused;
        const state = statusRefused ? 'outcome_unknown' : readyState === 'READY' ? 'succeeded' : 'failed';
        expect(observed, JSON.stringify(observed)).toMatchObject({ ok: true, result: {
            state, deploymentId: receipt.id, deploymentRevision: settledRevision } });
        expect(receipt).toMatchObject({ state, revision: settledRevision });
        if (stopped) {
            expect(receipt.cancelRequestedAtMs).toBe(2);
            expect(transitions[0]).toMatchObject({ expectedTargetLinkRevision: row.targetLink.revision });
        }
        expect(transitions).toHaveLength(1);
        if (scenario === 'concurrent observer') {
            expect(transitions[0]).toMatchObject({ expectedTargetLinkRevision: candidate.content.platform.targetLinkRevision });
        }
        const expectedProviderReads = rollbackStatusRefused ? [trafficRead]
            : state === 'succeeded' ? [deploymentRead, trafficRead] : [deploymentRead];
        expect(providerRequests).toEqual(expectedProviderReads);
        const stored = authored.artifacts.read(receipt.contentArtifactId);
        if (!stored) throw new Error('Expected retained receipt Artifact');
        const decoded = decodePlainArtifactStoredContent(stored.body);
        if (!decoded || typeof decoded !== 'object' || !('body' in decoded) || typeof decoded.body !== 'string')
            throw new Error('Expected persisted receipt content');
        const content = DeploymentPlatformContentV1Schema.parse(JSON.parse(decoded.body));
        expect(content.platform.targetLinkRevision).toBe(candidate.content.platform.targetLinkRevision);
        expect(content.platform.observation).toMatchObject({ state, providerDeploymentId: 'dpl_reviewed' });
        if (statusRefused) {
            expect(content.failure).toMatchObject({ code: 'deployment_platform_key_refused', phase: 'observe', effectAttempted: true });
            return;
        }
        expect(JSON.stringify({ observed, stored })).not.toContain('provider-private-output-must-not-escape');
        expect(JSON.stringify({ observed, stored })).not.toContain('preview-fixture-secret');
        expect(await executor.execute('deployments.receipts.observe', input, context))
            .toMatchObject({ ok: true, result: { state, deploymentRevision: settledRevision } });
        expect(transitions).toHaveLength(1);
        expect(providerRequests).toEqual(expectedProviderReads);
        if (scenario === 'READY') {
            // The version was live and went down later: only the platform knows, and the receipt keeps its own history.
            crashedAfterSettlement = true;
            const live = await executor.execute('deployments.observation.get', { ...input, targetLinkId: row.targetLink.id, live: true }, context);
            expect(live, JSON.stringify(live)).toMatchObject({ ok: true, result: { ok: true,
                receipt: { deployment: { id: receipt.id, state: 'succeeded' }, liveState: 'failed' } } });
            expect(providerRequests).toEqual([...expectedProviderReads, deploymentRead]);
            expect(receipt).toMatchObject({ state: 'succeeded', revision: settledRevision });
            expect(transitions).toHaveLength(1);
        }
    } finally {
        try { await sourceSession?.stop(); await githubRuntime?.dispose(); await mounted.dispose(); }
        finally {
            sessionEnv.restore(); reloadConfiguration(); resetActiveAccountSettingsSnapshotForTests();
            restoreHttp(); await app.close();
            if (githubHome) await rm(githubHome, { recursive: true, force: true });
        }
    }
}

for (const { scenario, title } of receiptCases) {
    it(`${title} through its real runtime`, () => runReceiptCase(scenario), 60_000);
}
