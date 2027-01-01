import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import * as privacyKit from 'privacy-kit';
import { expect, it, vi } from 'vitest';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_PROMOTE_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentCreateResultV1Schema, DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { installationXWingPublicKeyFixture, machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { registerAutomationActionIndexRoutes } from '../automations/registerAutomationActionIndexRoutes';
import { registerRemoteMcpRoutes } from '../mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '../mcp/remoteMcpTestWire';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createDeploymentSocketHome, type DeploymentSocketHomeFixture } from '@/testkit/deploymentSocketHome.testkit.mjs';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { dispatchOriginalAccountAction } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createCredentialedAccountArtifactStore } from '../../../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { configuration } from '../../../../../../cli/src/configuration';
import { createRequesterBoundDeploymentActionDeps } from '../../../../../../cli/src/daemon/externalActions/deploymentActionDeps';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readMachineSecretGrantTestSeedForIdentity } from '../../../../../../cli/src/deployments/secrets/machineSecretGrant.testkit';
import { pluginReloadController } from '../../../../../../cli/src/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '../../../../../../cli/src/plugins/testkit/admittedRuntime';
import { createFilesystemEffectAdmission } from '../../../../../../cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { adoptServerProfileHomeConnectionDescriptor } from '../../../../../../cli/src/server/serverProfiles';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0ControllerCredentials, readS0Installation } from '../../../../../../cli/src/deployments/deploymentDaemonIngress.composed.testkit';
import { createOwnServerDockerBoundary } from '../../../../../../cli/src/deployments/targets/ownServer/ownServerDeployment.testkit';
import { createOwnServerDeploymentRuntimeForHost } from '../../../../../../cli/src/deployments/targets/ownServer/ownServerDeploymentHostRuntime';

/** A second installed computer of the same person. */
async function addComputer(home: DeploymentSocketHomeFixture): Promise<DeploymentSocketHomeFixture> {
    const keys = installationKeyPairFixture();
    const machineId = randomUUID();
    const installationId = randomUUID();
    const daemonToken = await auth.createToken(home.accountId, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
    const signInId = (await auth.verifyToken(daemonToken))?.signIn?.id;
    if (!signInId) throw new Error('The second computer requires its own sign-in');
    await db.machine.create({ data: {
        id: machineId, accountId: home.accountId, signInId, active: true, installationId,
        installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
        installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(keys.publicKey)),
        metadata: encodePlainMachineStoredContent({ host: 'runtime', platform: 'linux', happyCliVersion: 'test',
            homeDir: home.baseDir, happyHomeDir: home.baseDir, ...machineMetadataKeysFixture(Buffer.from(keys.publicKey).toString('base64url')) }),
        dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
    } });
    return { ...home, machineId, installationId, keys, daemonToken };
}

// A person's token asks, with or without a question, and the controller carries every step out with its own sign-in.
it.skipIf(process.platform !== 'linux')('finishes a person\'s MCP and CI deployments, also on their other computer', () => withConfiguredDaemonTestHome({
    prefix: 'happier-mcp-approval-', env: { HAPPIER_ACTIVE_SERVER_ID: 'mcp-approval-profile' },
}, async () => {
    const resource = 'https://home.happier.example';
    let app: Parameters<typeof registerRemoteMcpRoutes>[0] | undefined;
    const home = await createDeploymentSocketHome({ encryptionMode: 'plain', configureApp: configured => {
        registerAutomationActionIndexRoutes(configured);
        registerRemoteMcpRoutes(configured, { oauth: { resolvePublicBaseUrl: () => resource } });
        app = configured;
    } });
    const cleanup: Array<() => unknown> = [home.close];
    try {
        vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
            () => installationBoundary.getStore() ?? readS0Installation(home));
        await adoptServerProfileHomeConnectionDescriptor({ observation: 'exact', createIfMissing: true,
            expectedProfileId: configuration.activeServerId, descriptor: { v: 1, homeServerIdentityId: home.serverId,
                canonicalServerUrl: home.baseUrl, revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] } });
        const mounted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        cleanup.push(() => mounted.dispose());
        const dockerDirectory = join(home.baseDir, 'docker');
        const docker = await createOwnServerDockerBoundary(dockerDirectory);
        vi.stubEnv('PATH', `${dockerDirectory}${delimiter}${process.env.PATH ?? ''}`);
        const image = await docker.registerImage('web', 'A');
        const lifetime = new AbortController();
        cleanup.push(() => lifetime.abort());

        const startComputer = async (computer: DeploymentSocketHomeFixture) => {
            const installed = readS0ControllerCredentials({ ...computer, token: computer.daemonToken });
            const admission = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => home.serverId,
                resolveHostIdentity: async () => ({ custodianAccountId: home.accountId, machineId: computer.machineId,
                    installationId: computer.installationId }) });
            const resolveRequesterIdentity: Parameters<typeof createOwnServerDeploymentRuntimeForHost>[0]['resolveRequesterIdentity'] = async context => {
                const requester = await admission.resolveActionRequester!(context);
                try { return requester.identity; } finally { await requester.dispose(); }
            };
            const host = { serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, machineId: computer.machineId, resolveRequesterIdentity,
                acquirePluginRuntimeRegistryLease: () => pluginReloadController.acquireRuntimeRegistry() };
            const runtime = createOwnServerDeploymentRuntimeForHost({ ...host, credentials: installed, signal: lifetime.signal });
            const daemon = await createS0DeploymentDaemonIngress({ home: computer, resolveDeploymentRequesterIdentity: resolveRequesterIdentity,
                createDeploymentActionDeps: (requester, operations) => createRequesterBoundDeploymentActionDeps({ ...host, runtime,
                    credentials: requester?.credentials ?? installed, installedCredentials: installed, runActionOperation: operations.runActionOperation,
                    ...(requester ? { savedSecretOperationContext: requester.savedSecretOperationContext } : {}) }) });
            cleanup.push(daemon.close);
            return daemon;
        };
        const other = await addComputer(home);
        await startComputer(home);
        const otherDaemon = await startComputer(other);
        // Each computer keeps its deployments in its own folder.
        const controllerHome = configuration.happyHomeDir;
        const otherHome = join(home.baseDir, 'other-computer');
        await mkdir(otherHome, { mode: 0o700 });
        vi.spyOn(configuration, 'happyHomeDir', 'get').mockImplementation(
            () => installationBoundary.getStore()?.installationId === other.installationId ? otherHome : controllerHome);

        const credentials = readS0ControllerCredentials(home);
        const signedInAs = (caller: typeof credentials) => createCliActionExecutorFromCredentials({ credentials: caller,
            readCredentials: async () => caller, externalActionClient: true, machineId: home.machineId,
            serverId: home.serverId, serverIdentityId: home.serverId, serverApiUrl: home.baseUrl });
        const run = (executor: ReturnType<typeof signedInAs>, actionId: ActionId, input: unknown) => runWithServerHttpBaseUrl(home.baseUrl,
            () => executor.execute(actionId, input, { surface: 'cli', authority: 'present_user', serverId: home.serverId,
                serverIdentityId: home.serverId, actionRequestId: randomUUID() }));
        const person = signedInAs(credentials);
        // The App sends its yes as a signed decision to the computer that holds the question.
        const signInToApp = async (accountId: string) => readS0ControllerCredentials({ ...home, token: await auth.createToken(accountId,
            undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }) });
        const approve = async (artifactId: string, signIn = signInToApp(home.accountId)) => dispatchOriginalAccountAction({
            actionId: APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, credentials: await signIn, authority: 'present_user', requestId: randomUUID(),
            input: { artifactId, decision: 'approve', serverIdentityId: home.serverId, originServerId: home.serverId },
            target: { kind: 'machine', machineId: home.machineId }, serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId });

        const post = async (path: string, body: unknown) => (await fetch(`${home.baseUrl}${path}`, { method: 'POST',
            headers: { Authorization: `Bearer ${home.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
        const artifacts = createCredentialedAccountArtifactStore(credentials);
        const save = async (kind: typeof DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 | typeof DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, content: unknown) => {
            const artifact = await runWithServerHttpBaseUrl(home.baseUrl, () => artifacts.create({
                header: { kind, title: 'MCP approval' }, body: JSON.stringify(content) }));
            return { contentArtifactId: artifact.artifactId, contentHeaderVersion: artifact.revision.headerVersion,
                contentBodyVersion: artifact.revision.bodyVersion };
        };
        const source = ProjectSourcesCreateOutputV1Schema.parse(await post('/v1/projects/sources',
            { serverId: home.serverId, requestKey: randomUUID(), name: 'MCP approval', audience: [] }));
        if (!source.ok) throw new Error(source.error);
        const document = JSON.stringify({ services: { web: { image: image.registryReference } } });
        const createEnvironment = async (name: string, runtime: DeploymentSocketHomeFixture) => {
            const created = DeploymentEnvironmentCreateResultV1Schema.parse(await post('/v1/deployments/environments', {
                serverId: home.serverId, projectSourceId: source.source.id, requestKey: randomUUID(),
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: home.machineId, buildMachineId: home.machineId,
                ...await save(DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DeploymentEnvironmentContentV1Schema.parse({ name,
                    retainPreviousDeployments: 1, bindings: [], definition: { kind: 'stored', contentRevision: 1, document,
                        services: ['web'], profiles: [], composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}` } })),
                firstTargetLink: { machines: [{ machineId: runtime.machineId, installationId: runtime.installationId }],
                    ...await save(DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, {}) },
            }));
            if (!created.ok) throw new Error(created.error);
            const address = { serverId: home.serverId, environmentId: created.environmentId };
            const read = await run(person, 'deployments.environments.get', address);
            if (!read.ok) throw new Error(read.errorCode);
            const detail = DeploymentEnvironmentGetResultV1Schema.parse(read.result);
            if (!detail.ok) throw new Error(detail.error);
            return { ...address, targetLinkId: detail.environment.runtimeTargetLinkId };
        };
        const receipts = (environmentId: string) => db.deployment.findMany({ where: { environmentId },
            select: { id: true, operation: true, state: true, requestedByAccountId: true } });

        const connect = async (accountId: string) => (await auth.createApiToken({ accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, 'MCP client'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: `${resource}/mcp`, scope: 'mcp:tools' } } })).token;
        const ask = async (token: string, actionId: ActionId, input: object) => {
            const response = await app!.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${token}` },
                payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
                    params: { name: 'action_execute', arguments: { actionId, machineId: home.machineId, input } } } }));
            expect(response.statusCode, response.body).toBe(200);
            const { result } = response.json<{ result: { content: [{ text: string }] } }>();
            return JSON.parse(result.content[0].text) as { errorCode?: string; details?: { artifactId?: string } };
        };
        const askApproval = async (token: string, actionId: ActionId, input: object) => {
            const asked = await ask(token, actionId, input);
            expect(asked, JSON.stringify(asked)).toMatchObject({ errorCode: 'approval_required', details: { artifactId: expect.any(String) } });
            return asked.details!.artifactId!;
        };
        const client = await connect(home.accountId);

        const deployAsPerson = async (environment: Awaited<ReturnType<typeof createEnvironment>>) => {
            const deployed = await run(person, DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...environment, requestKey: randomUUID() });
            const review = deployed.ok ? ActionApprovalRequestCreatedResultSchema.safeParse(deployed.result) : undefined;
            const outcome = review?.success ? await approve(review.data.artifactId) : deployed;
            const [released] = await receipts(environment.environmentId);
            expect(released, JSON.stringify({ outcome, docker: await docker.readFailures() })).toMatchObject({ state: 'succeeded' });
            return released!;
        };
        const staging = await createEnvironment('Staging', home);
        const released = await deployAsPerson(staging);

        const live = await createEnvironment('Live', home);
        const promotion = await askApproval(client, DEPLOYMENT_PROMOTE_ACTION_ID_V1, { serverId: home.serverId,
            environmentId: live.environmentId, sourceEnvironmentId: staging.environmentId, sourceDeploymentId: released.id,
            artifact: 'image', requestKey: randomUUID() });
        // A yes in the CLI ends the same way as one in the App.
        const promoted = await run(person, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId: promotion, decision: 'approve' });
        expect.soft(promoted, JSON.stringify(promoted)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect.soft(await receipts(live.environmentId)).toEqual([expect.objectContaining({
            operation: 'promote', state: 'succeeded', requestedByAccountId: home.accountId })]);

        const elsewhere = await createEnvironment('Elsewhere', other);
        const childMethod = `${other.machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`;
        const childCalls = () => otherDaemon.readReceivedMethods().filter(method => method === childMethod).length;
        const succeeded = (operation: string) => expect.objectContaining({ operation, state: 'succeeded', requestedByAccountId: home.accountId });
        const deploy = () => ({ ...elsewhere, requestKey: randomUUID() });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect(await ask(await connect(stranger.id), DEPLOYMENT_DEPLOY_ACTION_ID_V1, deploy())).toMatchObject({ errorCode: 'target_not_local' });
        const question = await askApproval(client, DEPLOYMENT_DEPLOY_ACTION_ID_V1, deploy());
        expect(await approve(question, signInToApp(stranger.id))).toMatchObject({ ok: false });
        expect(await db.artifact.findUnique({ where: { id: question } })).toMatchObject({ approvalState: 'open' });
        expect(await receipts(elsewhere.environmentId)).toEqual([]);
        const beforeDeploy = childCalls();
        const deployed = await approve(question);
        expect.soft(deployed, JSON.stringify(deployed)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect.soft(childCalls()).toBeGreaterThan(beforeDeploy);
        expect.soft(await receipts(elsewhere.environmentId)).toEqual([succeeded('deploy')]);

        // CI holds a token for this one Environment and needs no yes.
        const ci = await auth.createApiToken({ accountId: home.accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(home.accountId, 'CI'),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, approve: false, create: null,
                actions: { families: [], ids: [DEPLOYMENT_DEPLOY_ACTION_ID_V1, 'action.operations.get'] },
                targets: { sessions: [], machines: [], environments: [elsewhere.environmentId] } }),
            deployment: { serverId: home.serverId, environmentId: elsewhere.environmentId, deployApproval: 'automatic' } });
        const deployFromCi = (input: object) => app!.inject({ method: 'POST', url: `/v1/actions/${DEPLOYMENT_DEPLOY_ACTION_ID_V1}`,
            headers: { authorization: `Bearer ${ci.token}` },
            payload: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: home.machineId }, input } });
        const callsBeforeRefusal = childCalls();
        const refused = await deployFromCi({ serverId: home.serverId, environmentId: staging.environmentId, requestKey: randomUUID() });
        expect(refused.statusCode, refused.body).toBe(403);
        expect(await receipts(staging.environmentId)).toEqual([released]);
        expect(childCalls()).toBe(callsBeforeRefusal);
        const beforeCi = childCalls();
        const fromCi = await deployFromCi(deploy());
        await vi.waitFor(async () => expect(await receipts(elsewhere.environmentId), fromCi.body)
            .toEqual([succeeded('deploy'), succeeded('deploy')]), { timeout: 30_000 }).catch((error: unknown) => expect.soft(error).toBeUndefined());
        expect.soft(childCalls()).toBeGreaterThan(beforeCi);

        // A token limited to the controlling computer doesn't reach the computer that runs the Environment.
        const limited = await auth.createApiToken({ accountId: home.accountId, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(home.accountId, 'One computer'),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, create: null,
                targets: { sessions: [], machines: [home.machineId] },
                oauth: { resource: `${resource}/mcp`, scope: 'mcp:tools' } }) });
        const beforeOutOfReach = childCalls();
        const receiptsBeforeOutOfReach = await receipts(elsewhere.environmentId);
        const teardownInput = { ...elsewhere, reason: 'manual' };
        const targetDenied = { errorCode: 'credential_scope_denied', details: { reason: 'target_not_granted' } };
        expect(await ask(limited.token, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, {
            ...teardownInput, requestKey: randomUUID(), machines: [other.machineId],
        })).toMatchObject(targetDenied);
        expect(await ask(limited.token, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, {
            ...teardownInput, requestKey: randomUUID(),
        })).toMatchObject(targetDenied);
        expect(childCalls()).toBe(beforeOutOfReach);
        expect(await receipts(elsewhere.environmentId)).toEqual(receiptsBeforeOutOfReach);

        const teardown = await askApproval(client, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, { ...elsewhere, requestKey: randomUUID(), reason: 'manual' });
        const beforeTeardown = childCalls();
        const tornDown = await approve(teardown);
        expect.soft(tornDown, JSON.stringify(tornDown)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect.soft(childCalls()).toBeGreaterThan(beforeTeardown);
        expect.soft(await receipts(elsewhere.environmentId)).toContainEqual(succeeded('teardown'));

        // The computer's sign-in stays out of the questions, their answers and the receipts.
        const contents = await db.deployment.findMany({ where: { environmentId: elsewhere.environmentId }, select: { contentArtifactId: true } });
        const stored = JSON.stringify(await runWithServerHttpBaseUrl(home.baseUrl, () => Promise.all(
            [promotion, question, teardown, ...contents.flatMap(row => row.contentArtifactId ?? [])].map(id => artifacts.read(id)))));
        expect(stored).toContain(DEPLOYMENT_TEARDOWN_ACTION_ID_V1);
        expect(stored).not.toContain(home.daemonToken);
    } finally {
        try { for (const dispose of cleanup.reverse()) await dispose(); }
        finally { vi.unstubAllEnvs(); vi.restoreAllMocks(); }
    }
}), 300_000);
