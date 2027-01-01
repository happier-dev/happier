import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import axios, { AxiosHeaders, type AxiosRequestConfig } from 'axios';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';

import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { bindExternalActionExecutionAuthorizationHttpPathV1, bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 as deployId, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 as actionId } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createEmptyActionAutomationPortV1 } from '../../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit';
import { installationXWingSeedFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createPlainAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { TEAM_ARTIFACT_CREATE_RECIPIENTS_PATH_V1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

let tempHome: string;
let previousHome: string | undefined;
beforeAll(async () => {
    tempHome = await mkdtemp(join(tmpdir(), 'happier-foreign-environment-'));
    previousHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = tempHome;
    (await import('../../../../../cli/src/configuration')).reloadConfiguration();
});
afterAll(async () => {
    if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = previousHome;
    (await import('../../../../../cli/src/configuration')).reloadConfiguration();
    await rm(tempHome, { recursive: true, force: true });
});

it.each([
    { title: 'creates in an existing Team Project', project: 'existing', custodianMode: 'e2ee' },
    { title: 'creates and first deploys from the colleague’s CLI in an existing Team Project', project: 'existing', custodianMode: 'e2ee', cli: true },
    { title: 'creates in a new Team Project', project: 'new', custodianMode: 'e2ee' },
    { title: 'keeps a plain requester’s new Team items encrypted', project: 'new', custodianMode: 'e2ee', plainRequester: true },
    { title: 'preserves Personal creation for a plain requester', project: 'new', custodianMode: 'plain', plainRequester: true, personal: true },
    { title: 'carries the Home’s refusal of the Machine owner’s Team write', project: 'new',
        custodianMode: 'e2ee', refuseTeamWrite: true },
    { title: 'refuses a Machine Use requester before preparation', project: 'existing', custodianMode: 'e2ee',
        useOnly: true, errorCode: 'deployment_access_denied' },
    { title: 'refuses a plain Machine owner for an encrypted requester', project: 'new', custodianMode: 'plain',
        errorCode: 'deployment_create_machine_encryption_unavailable' },
    { title: 'refuses an encrypted Machine owner with no local key', project: 'new', custodianMode: 'e2ee',
        missingKey: true, errorCode: 'deployment_create_machine_encryption_unavailable' },
    { title: 'asks the Machine owner to create when only their content root is installed', project: 'new', custodianMode: 'e2ee',
        contentRootOnly: true, errorCode: 'deployment_create_requires_machine_owner_fresh_create' },
    { title: 'refuses a changed Team owner', project: 'existing', custodianMode: 'e2ee', changedTeam: true,
        errorCode: 'source_changed' },
    { title: 'refuses Personal Projects on a foreign Machine', project: 'new', custodianMode: 'e2ee', personal: true,
        errorCode: 'deployment_personal_create_requires_own_machine' },
] as const)('$title', async scenario => {
    const { project, custodianMode } = scenario;
    const fromCli = 'cli' in scenario;
    const requesterMode = 'plainRequester' in scenario ? 'plain' : 'e2ee';
    const role = 'useOnly' in scenario ? 'use' : 'manage';
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const socket = installDisconnectedServerSocketBoundary();
    onTestFinished(async () => { socket.dispose(); await homes.reset(); });
    await homes.reset();

    const requesterId = 'team-admin-c';
    const custodian = { accountId: 'computer-owner-a', displayName: 'Computer owner' };
    const team = { kind: 'team', teamId: 'team-ab-c' } as const;
    const owner = 'personal' in scenario ? { kind: 'account', accountId: requesterId } as const : team;
    const nativeTeam = owner.kind === 'team';
    const installedSecret = new Uint8Array(32).fill(17);
    const installedToken = createAccountTokenForTests(custodian.accountId, { currentAccount: true });
    const machineId = 'shared-controller';
    const installationId = 'installation-of-a';
    const serverIdentityId = 'srv_foreign_create';
    const serverUrl = 'https://foreign-create.test';
    const token = createAccountTokenForTests(requesterId, { currentAccount: true });
    const daemonToken = createOtherComputerSignInTokenForTests(requesterId, machineId);
    const secret = new Uint8Array(32).fill(83);
    const serverId = await homes.addHome({ name: 'Team Home', serverUrl, serverIdentityId, accountId: requesterId,
        currentAccount: true, active: false, accountEncryptionMode: requesterMode,
        credentials: requesterMode === 'plain' ? { token } : { token, secret: encodeBase64(secret, 'base64url') } });
    const currentnessPath = '/v1/account/encryption/currentness';
    const currentness = requesterMode === 'plain' ? createPlainAccountEncryptionCurrentnessFixture()
        : await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: requesterId,
        homeId: serverIdentityId, secret });
    const installedLegacyCurrentness = custodianMode === 'plain' ? createPlainAccountEncryptionCurrentnessFixture()
        : await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: custodian.accountId,
        homeId: serverIdentityId, secret: installedSecret });
    const installedCurrentness = 'contentRootOnly' in scenario ? { ...installedLegacyCurrentness, accountScopedWriteV2At: 1,
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(installedSecret)) }
        : installedLegacyCurrentness;
    homes.answer(serverId, `GET ${currentnessPath}`, { body: currentness });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const requester = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => requester.dispose());
    const { encryption } = await requester.resolveAccountEncryption();
    if (requesterMode === 'e2ee' && !encryption) throw new Error('Expected the App to have the requester’s encryption');
    async function allowActions(surface: 'cli' | 'ui', ...ids: (typeof actionId | typeof deployId)[]) {
        await homes.setActionPolicy(serverId, ids, surface, 'allowed');
        if (!encryption) return;
        const path = '/v2/account/settings';
        const policy = await homes.request(`${serverUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
        const snapshot = await policy.json();
        const content = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            kind: 'account_settings', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: encryption.getContentPrivateKey() }, payload: snapshot.content.v,
            randomBytes: length => new Uint8Array(length).fill(17),
        }) };
        homes.answer(serverId, `GET ${path}`, { body: { ...snapshot, content } });
    }
    const boundary = { serverUrl, serverIdentityId, accountId: requesterId, custodian, sharedMachineRole: role, encryption: encryption ?? undefined,
        accessClass: 'full',
        installationId, machineId, tokenEpoch: 0, requesterInvocation: 'none',
        execute() { throw new Error('Relay must use the real installed daemon'); } } as const;
    const home = await createExternalActionAccountHttpBoundary({ ...boundary, actionId });
    const deployHome = await createExternalActionAccountHttpBoundary({ ...boundary, actionId: deployId,
        deploymentSource: { id: project === 'existing' ? 'source' : 'created-source', revision: 6 } });

    // The test Home advertises this fixture installation. Give the daemon the matching private installation keys only.
    const { configuration } = await import('../../../../../cli/src/configuration');
    if (fromCli) {
        const { updateSettings } = await import('../../../../../cli/src/persistence');
        const id = configuration.activeServerId;
        await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, [id]: {
            id, name: 'Team Home', serverUrl, webappUrl: serverUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
            homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1,
                homeServerIdentityId: serverIdentityId, canonicalServerUrl: serverUrl, revision: 1,
                endpoints: [{ kind: 'https', url: serverUrl }] },
        } } }));
    }
    const privateKey = home.installationPrivateKey;
    const publicKey = privateKey.subarray(32);
    await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
    await writeFile(configuration.installationIdentityFile, JSON.stringify({
        version: 1, installationId, createdAt: 1, publicKey: encodeBase64(publicKey, 'base64url'),
        privateKey: encodeBase64(privateKey, 'base64url'),
        xWingSeed: encodeBase64(installationXWingSeedFixture(deriveMachineInstallationMlDsa65PublicKey(privateKey)), 'base64url'),
    }), { mode: 0o600 });

    const mintPath = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
    const verifyPath = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(actionId);
    const deployMint = bindExternalActionExecutionAuthorizationHttpPathV1(deployId);
    const deployVerify = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(deployId);
    const homePaths = ['/v1/machines', `/v1/machines/${machineId}`, `/v1/machines/${machineId}/access`, '/v1/machines/read-batch', mintPath, deployMint];
    for (const path of homePaths) {
        homes.answer(serverId, path, { select: async (_body, request) => {
            const response = await (path === deployMint ? deployHome : home).handle(new URL(request.url), request.init);
            if (!response) throw new Error(`Missing Home fixture for ${path}`);
            const body: unknown = await response.json();
            if ((path !== mintPath && path !== deployMint) || !response.ok) return { status: response.status, body };
            const root = ExternalActionExecutionAuthorizationV1Schema.parse(body);
            return { body: { ...root, binding: { ...root.binding, admittedMachineRole: role } } };
        } });
    }

    const signedCurrentnessReads: string[] = [];
    const writes: string[] = [];
    const storedArtifacts = new Map<string, Record<string, unknown>>();
    const environments = new Map<string, { environmentId: string; projectSourceId: string; runtimeTargetLinkId: string;
        contentArtifactId: string; linkArtifactId: string; definitionCommitment: unknown }>();
    function environmentDetail(environmentId: string) {
        const row = Array.from(environments.values()).find(candidate => candidate.environmentId === environmentId);
        if (!row) throw new Error('Expected the Home to read the just-created Environment');
        return { ok: true, environment: createDeploymentEnvironmentHeaderV1({ id: row.environmentId, serverId: serverIdentityId,
            owner, projectSourceId: row.projectSourceId, revision: 1, contentArtifactId: row.contentArtifactId,
            runtimeTargetLinkId: row.runtimeTargetLinkId, createdByAccountId: requesterId,
            controllerMachineId: machineId, buildMachineId: machineId }),
        secretScope: { status: 'ready', reason: 'secret_scope_current', requiredGrantCount: 0, missingGrantCount: 0 },
        targetLinks: [createDeploymentTargetLinkHeaderV1({ id: row.runtimeTargetLinkId, environmentId: row.environmentId,
            contentArtifactId: row.linkArtifactId, machines: [machineId], members: [{ machineId, installationId, state: 'active' }],
            state: 'configured', activeDeploymentId: undefined, createdByAccountId: requesterId })] };
    }
    let daemonHttpError: unknown;
    let cliObservedProject = false;
    async function daemonHttp(config: AxiosRequestConfig) {
        const url = new URL(String(config.url));
        const method = config.method?.toUpperCase() ?? 'GET';
        const headers = new Headers(Object.entries(config.headers ?? {}).map(([key, value]) => [key, String(value)]));
        const respond = (data: unknown, status = 200) => ({ status, data, config: { ...config, headers: new AxiosHeaders() }, statusText: '', headers: {} });
        expect(url.origin).toBe(serverUrl);
        if (url.pathname === verifyPath || url.pathname === deployVerify) {
            const result = await (url.pathname === deployVerify ? deployHome : home).handle(url, { method, headers, body: JSON.stringify(config.data) });
            if (!result) throw new Error('Expected the Home to verify the signed root');
            return respond(await result.json(), result.status);
        }
        if (fromCli && (homePaths.includes(url.pathname) || url.pathname === `/v1/actions/${actionId}`
            || url.pathname === `/v1/actions/${deployId}` || url.pathname === '/v2/account/settings'
            || url.pathname === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`)) {
            expect(headers.get('Authorization')).toBe(`Bearer ${token}`);
            const result = await homes.request(url.toString(), { method, headers, body: JSON.stringify(config.data) });
            return respond(await result.json(), result.status);
        }
        if (fromCli && method === 'POST') {
            const signIn = await home.handle(url, { method, headers, body: JSON.stringify(config.data) });
            if (signIn) {
                expect(headers.get('Authorization')).toBe(`Bearer ${token}`);
                return respond(await signIn.json(), signIn.status);
            }
            if (url.pathname === '/v1/kv') {
                const key = requesterMachineNoticeKey(machineId);
                expect(config.data).toMatchObject({ mutations: [{ key, version: -1 }] });
                return respond({ success: true, results: [{ key, version: 0 }] });
            }
        }
        if (method === 'GET' && url.pathname === '/v1/account/profile') {
            return respond({ id: headers.get('Authorization') === `Bearer ${installedToken}` ? custodian.accountId : requesterId });
        }
        if (method === 'GET' && [currentnessPath, '/v1/account/encryption/seal-currentness'].includes(url.pathname)) {
            if (headers.get('Authorization') === `Bearer ${installedToken}`) {
                expect(headers.has(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toBe(false);
                return respond(installedCurrentness);
            }
            const proof = headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER);
            if (proof) signedCurrentnessReads.push(proof);
            else if (!fromCli || headers.get('Authorization') !== `Bearer ${token}`) {
                expect(headers.get('Authorization')).toBe(`Bearer ${daemonToken}`);
            }
            return respond(currentness);
        }
        if (method === 'GET' && url.pathname === '/v1/account/encryption') return respond({
            mode: headers.get('Authorization') === `Bearer ${installedToken}` ? custodianMode : requesterMode, updatedAt: 1,
        });
        if (method === 'GET' && url.pathname === '/v2/account/settings' && requesterMode === 'plain') {
            return respond({ version: 1, content: { t: 'plain', v: {} } });
        }
        if (method === 'GET' && url.pathname === '/v1/projects/sources/source') {
            if (fromCli && headers.get('Authorization') === `Bearer ${token}`) cliObservedProject = true;
            return respond({ ok: true, canManage: true,
                source: { id: 'source', revision: 6, name: 'Team Project', owner: 'changedTeam' in scenario ? { ...team, teamId: 'other-team' } : owner, audience: [], createdByAccountId: custodian.accountId } });
        }
        if (method === 'GET' && url.pathname === '/v1/projects/source/deployment-defaults') return respond({ ok: true,
            projectSourceId: 'source', sourceRevision: 6, revision: 0, content: null });
        const environmentPath = /^\/v1\/deployments\/environments\/([^/]+)$/.exec(url.pathname);
        if (method === 'GET' && environmentPath) return respond(environmentDetail(environmentPath[1]!));
        if (method === 'GET' && /^\/v1\/deployments\/environments\/[^/]+\/deployments$/.test(url.pathname)) {
            return respond({ ok: true, items: [], nextCursor: null });
        }
        const artifactPath = /^\/v1\/artifacts\/([^/]+)$/.exec(url.pathname);
        if (method === 'GET' && artifactPath) {
            const artifact = storedArtifacts.get(artifactPath[1]!);
            if (!artifact) return respond({ error: 'artifact_not_found' }, 404);
            const isCustodian = headers.get('Authorization') === `Bearer ${installedToken}`;
            if (!isCustodian && !(fromCli && headers.get('Authorization') === `Bearer ${token}`)) {
                expect(headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toMatch(new RegExp(
                `^test-external-action-authorization:${nativeTeam ? 'deploy' : '(?:apply|deploy)'}-${project}$`));
            }
            return respond({ ...artifact, access: !nativeTeam || isCustodian ? 'owner' : 'edit', encryptionMode: nativeTeam ? 'e2ee' : 'plain' });
        }
        if (method !== 'GET') writes.push(url.pathname);
        if (method === 'GET' && url.pathname === TEAM_ARTIFACT_CREATE_RECIPIENTS_PATH_V1) {
            expect(headers.get('Authorization')).toBe(`Bearer ${installedToken}`);
            expect(headers.has(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toBe(false);
            expect(url.searchParams.get('teamId')).toBe(team.teamId);
            if ('refuseTeamWrite' in scenario) return respond({ error: 'artifact_access_forbidden' }, 403);
            return respond({ teamId: team.teamId, recipients: [] });
        }
        if (method === 'POST' && url.pathname === '/v1/artifacts') {
            if (nativeTeam) {
                expect(headers.get('Authorization')).toBe(`Bearer ${installedToken}`);
                expect(headers.has(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toBe(false);
                expect(config.data).toMatchObject({ owner: team, body: expect.any(String), id: expect.any(String) });
                expect(config.data.body).not.toContain('nginx:1');
                expect(config.data.header).not.toContain('Team image');
            } else {
                expect(headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toBe(`test-external-action-authorization:team-image-${project}`);
                expect(config.data).toMatchObject({ body: expect.any(String), id: expect.any(String) });
                expect(decodePlainArtifactStoredContent(config.data.body)).toMatchObject({ body: expect.any(String) });
            }
            const artifact = { ...config.data, access: 'owner', ...(nativeTeam ? {} : { ownerAccountId: requesterId }),
                publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
            storedArtifacts.set(artifact.id, artifact);
            return respond(artifact);
        }
        if (method === 'POST' && url.pathname === '/v1/deployments/environments') {
            expect(headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toMatch(new RegExp(`^test-external-action-authorization:(?:apply|retry)-${project}$`));
            expect(storedArtifacts.has(config.data.contentArtifactId)).toBe(true);
            expect(storedArtifacts.has(config.data.firstTargetLink.contentArtifactId)).toBe(true);
            const result = environments.get(config.data.requestKey);
            if (result) {
                expect(config.data.definitionCommitment).toEqual(result.definitionCommitment);
                return respond({ ok: true, revision: 1, environmentId: result.environmentId,
                    projectSourceId: result.projectSourceId, runtimeTargetLinkId: result.runtimeTargetLinkId, replayed: true });
            }
            const created = { environmentId: config.data.preparedEnvironmentId,
                projectSourceId: config.data.projectSourceId ?? 'created-source', runtimeTargetLinkId: 'created-link' };
            environments.set(config.data.requestKey, { ...created, contentArtifactId: config.data.contentArtifactId,
                linkArtifactId: config.data.firstTargetLink.contentArtifactId, definitionCommitment: config.data.definitionCommitment });
            return respond({ ok: true, revision: 1, ...created });
        }
        throw new Error(`Unexpected daemon HTTP request ${method} ${url.pathname}`);
    }
    const answerDaemon = (config: AxiosRequestConfig) => daemonHttp(config).catch(error => {
        daemonHttpError = error;
        throw error;
    });
    const get = vi.spyOn(axios, 'get').mockImplementation((url, config) => answerDaemon({ ...config, url, method: 'GET' }));
    const post = vi.spyOn(axios, 'post').mockImplementation((url, data, config) => answerDaemon({ ...config, url, method: 'POST', data }));
    const request = vi.spyOn(axios, 'request').mockImplementation(answerDaemon);
    const sockets = await import('../../../../../cli/src/api/session/sockets');
    const daemonSocket = vi.spyOn(sockets, 'createUserScopedSocketConnection').mockImplementation(() => {
        throw new Error('No socket transport in this HTTP fixture');
    });
    onTestFinished(() => { get.mockRestore(); post.mockRestore(); request.mockRestore(); daemonSocket.mockRestore(); });

    const { executeExternalAction } = await import('../../../../../cli/src/daemon/externalActions/executeExternalAction');
    const { testAccountActionCustody } = await import('../../../../../cli/src/rpc/handlers/externalAction.testkit');
    const { prepareRequesterAccountActionContext } = await import('../../../../../cli/src/daemon/sessionEncryption/requesterAccountActionProjection');
    const { createRequesterBoundDeploymentActionDeps } = await import('../../../../../cli/src/daemon/externalActions/deploymentActionDeps');
    const { verifyExternalActionExecutionAuthorizationCurrent } = await import('../../../../../cli/src/api/externalActionExecutionAuthorization');
    const installedCredentials = { token: installedToken, encryption: custodianMode === 'plain' || 'missingKey' in scenario ? null
        : 'contentRootOnly' in scenario ? { type: 'rotatedContent' as const, contentRoot: installedSecret, recoveryLocator: new Uint8Array(32) }
        : { type: 'legacy' as const, secret: installedSecret } };
    const host = { machineId, serverId: serverIdentityId, serverHttpBaseUrl: serverUrl };
    const nativeCandidate = vi.fn<NonNullable<import('../../../../../cli/src/deployments/targets/ownServer/ownServerDeploymentTarget').OwnServerDeploymentRuntime['acquireCandidate']>>(async (_request, opened) => {
        expect(opened.environment.createdByAccountId).toBe(requesterId);
        expect(opened.content).toMatchObject({ name: 'Team image', definition: { kind: 'stored' },
            ...(nativeTeam ? { secretAnchor: expect.any(Object) } : {}) });
        expect(opened.targetLinks).toHaveLength(1);
        throw createActionExecuteFailureError({ ok: false, errorCode: 'docker_unavailable', error: 'docker_unavailable' });
    });
    const deployment = createRequesterBoundDeploymentActionDeps({ ...host, installedCredentials, credentials: installedCredentials,
        resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
        runtime: { acquireCandidate: nativeCandidate, async acquire() { throw new Error('Unexpected rollout before native preparation'); } } });
    const executor = createActionExecutor({ ...deployment, actionAutomations: createEmptyActionAutomationPortV1(requesterId) });
    let daemonResponse: Awaited<ReturnType<typeof executeExternalAction>> | undefined;
    const readDaemonResponse = () => daemonResponse;
    let relayError: unknown;
    let preparationError: unknown;
    async function relay(id: typeof actionId | typeof deployId, body: unknown) {
        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!executionAuthorization) throw new Error('Expected the App’s admitted request');
        if (requesterMode === 'e2ee') expect(envelope.v).toBe(2);
        const { binding } = executionAuthorization;
        if (!('authentication' in binding) || !binding.authentication) throw new Error('Expected an Account caller');
        const { authentication } = binding;
        const reply = daemonResponse = await executeExternalAction({ actionId: id, envelope, executionAuthorization,
            currentMachineId: machineId, currentInstallationId: installationId, currentAccountId: custodian.accountId,
            currentServerId: serverIdentityId, currentServerHttpBaseUrl: serverUrl,
            receivingCustody: testAccountActionCustody, receivingFullMachine: true, surface: fromCli ? 'cli' : 'ui',
            machineAdmission: { actorAccountId: requesterId, custodianAccountId: custodian.accountId, machineId,
                installationId, role, encryptionMode: requesterMode },
            externalActionMachineRequestPrivateKey: privateKey,
            principal: { accountId: requesterId, authority: 'present_user', authentication },
            verifyExecutionAuthorization: async ({ authorization }) => verifyExternalActionExecutionAuthorizationCurrent({
                authorization, effectActionId: id, target: authorization.binding.target,
                installationId, privateKey, serverHttpBaseUrl: serverUrl }),
            prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ ...host, ...request, serverIdentityId,
                installationId, installationPrivateKey: privateKey, purpose: request.purpose ?? { kind: 'external_action' },
                ownCredentials: installedCredentials, isCurrent: async () => true,
                createExecutor: admitted => {
                    expect(admitted.credentials).toMatchObject({ token: daemonToken, encryption: null });
                    return executor;
                },
            }).catch(error => { preparationError = error; throw error; }),
            resolveTarget: async ({ target }) => target ?? null, executor,
        });
        if (reply.kind !== 'response') throw new Error(`Daemon rejected fixture ingress: ${JSON.stringify(reply)}`);
        return { body: reply.prepared.response };
    }
    for (const id of [actionId, deployId] as const) {
        homes.answer(serverId, `POST /v1/actions/${id}`, { select: async body => {
            try { return await relay(id, body); }
            catch (error) { relayError = error; throw error; }
        } });
    }

    if (fromCli) {
        await allowActions('cli', actionId, deployId);
        const { createCliActionExecutorFromCredentials } = await import('../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials');
        const { createActionSettingsProvider } = await import('../../../../../cli/src/settings/actionsSettingsProvider');
        const cli = createCliActionExecutorFromCredentials({
            credentials: { token, encryption: { type: 'legacy', secret }, credentialProvenance: 'stored_session' },
            externalActionClient: true, machineId, serverId: configuration.activeServerId, serverIdentityId, serverApiUrl: serverUrl,
            actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
        });
        const create = (actionRequestId: string) => cli.execute(actionId, { mode: 'apply', serverId: serverIdentityId, projectSourceId: 'source',
            name: 'Team image', requestKey: 'same-team-create', protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            definition: { from: 'image', image: 'nginx:1', port: 80 },
            firstTargetLink: { machines: [{ machineId, installationId }] },
        }, { surface: 'cli', actionRequestId });
        const created = await create('apply-existing');
        if (daemonHttpError) throw daemonHttpError;
        if (preparationError) throw preparationError;
        if (relayError) throw relayError;
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { ok: true, runtimeTargetLinkId: 'created-link' } });
        expect(cliObservedProject).toBe(true);
        expect(storedArtifacts.size).toBe(2);
        expect(environments.size).toBe(1);
        if (!created.ok) throw new Error('Expected the CLI Create to succeed');
        const environment = DeploymentEnvironmentCreateResultV1Schema.parse(created.result);
        if (!environment.ok || !environment.runtimeTargetLinkId) throw new Error('Expected created Environment with a Link');
        daemonResponse = undefined;
        const deployed = await cli.execute(deployId, { serverId: serverIdentityId, environmentId: environment.environmentId,
            targetLinkId: environment.runtimeTargetLinkId }, { surface: 'cli', actionRequestId: 'deploy-existing' });
        if (daemonHttpError) throw daemonHttpError;
        if (preparationError) throw preparationError;
        if (relayError) throw relayError;
        expect(deployed, JSON.stringify({ deployed, relayed: readDaemonResponse()?.kind, paths: homes.requests.map(request => request.path) })).toMatchObject({ ok: false, errorCode: 'docker_unavailable' });
        expect(nativeCandidate).toHaveBeenCalledOnce();
        const replayed = await create('retry-existing');
        if (daemonHttpError) throw daemonHttpError;
        if (preparationError) throw preparationError;
        if (relayError) throw relayError;
        expect(replayed).toMatchObject({ ok: true, result: { ok: true, environmentId: environment.environmentId,
            runtimeTargetLinkId: environment.runtimeTargetLinkId, replayed: true } });
        expect(environments.size).toBe(1);
        return;
    }

    const { createUiDeploymentActionDeps } = await import('./deploymentActions');
    const app = createUiDeploymentActionDeps(requester);
    const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const }, serverId,
        runtimeAccountId: requesterId, actionRequestId: `team-image-${project}` };
    const result = await app.prepareDeploymentEnvironmentCreate!({
        input: { serverId, requestKey: 'same-team-create', name: 'Team image',
            ...(project === 'existing' ? { projectSourceId: 'source', expectedOwner: owner } : { newProject: { name: 'Team Project', requestKey: 'new-team-project', owner } }),
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            definition: { from: 'image', image: 'nginx:1', port: 80 },
            firstTargetLink: { machines: [{ machineId, installationId }] } },
        context,
    });
    if (daemonHttpError) throw daemonHttpError;
    if (preparationError) throw preparationError;
    if (relayError) throw relayError;
    expect(readDaemonResponse()?.kind).toBe('response');
    expect(result, JSON.stringify(result)).toMatchObject('errorCode' in scenario
        ? { ok: false, errorCode: scenario.errorCode }
        : nativeTeam ? { input: { mode: 'apply' }, preview: { definitionCommitment: expect.any(String) } }
            : { input: { definitionCommitment: expect.any(String) }, preview: { environmentName: 'Team image' } });
    if (nativeTeam || requesterMode === 'e2ee') {
        expect(signedCurrentnessReads).toEqual([]);
        expect(writes).toEqual([]);
    } else {
        expect(writes).toEqual(['/v1/artifacts', '/v1/artifacts']);
    }
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
    if ('errorCode' in result) return;
    const created = await app.deploymentAction!(actionId, result.input, { ...context, actionRequestId: `apply-${project}` });
    if (daemonHttpError) throw daemonHttpError;
    if (preparationError) throw preparationError;
    if (relayError) throw relayError;
    if ('refuseTeamWrite' in scenario) {
        expect(created).toMatchObject({ ok: false, errorCode: 'artifact_access_forbidden' });
        expect(writes).toEqual([]);
        return;
    }
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true, runtimeTargetLinkId: 'created-link' });
    expect(storedArtifacts.size).toBe(2);
    expect(environments.size).toBe(1);
    expect(homes.artifacts(serverId).list()).toHaveLength(0);
    if ('plainRequester' in scenario && nativeTeam) return;
    if (!('ok' in created) || !created.ok || !('environmentId' in created)) throw new Error('Expected created Environment');
    await allowActions('ui', deployId);
    homes.answer(serverId, `GET /v1/deployments/environments/${created.environmentId}`, { body: environmentDetail(created.environmentId) });
    daemonResponse = undefined;
    const deployed = await app.deploymentAction!(deployId, { serverId, environmentId: created.environmentId,
        targetLinkId: 'created-link' }, { ...context, actionRequestId: `deploy-${project}` });
    if (daemonHttpError) throw daemonHttpError;
    if (preparationError) throw preparationError;
    if (relayError) throw relayError;
    expect(deployed, JSON.stringify({ deployed, relayed: readDaemonResponse()?.kind, paths: homes.requests.map(request => request.path) })).toMatchObject({ ok: false, errorCode: 'docker_unavailable' });
    expect(nativeCandidate).toHaveBeenCalledOnce();
    if (!nativeTeam) return;
    const replayed = await app.deploymentAction!(actionId, result.input, { ...context, actionRequestId: `retry-${project}` });
    if (daemonHttpError) throw daemonHttpError;
    if (preparationError) throw preparationError;
    if (relayError) throw relayError;
    expect(replayed).toMatchObject({ ok: true, environmentId: created.environmentId, runtimeTargetLinkId: 'created-link', replayed: true });
    expect(environments.size).toBe(1);
});
