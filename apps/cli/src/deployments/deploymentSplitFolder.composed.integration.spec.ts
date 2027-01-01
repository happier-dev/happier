import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestPublicSettlementSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import {
    DEPLOYMENT_DEPLOY_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
    DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
    DEPLOYMENT_TARGET_LINK_ACTION_ID_V1,
    DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentExecutionFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import {
    DeploymentBindingsSetResultV1Schema,
    DeploymentEnvironmentCreateResultV1Schema,
    DeploymentEnvironmentGetResultV1Schema,
    DeploymentEnvironmentUpdateResultV1Schema,
    DeploymentReceiptResultV1Schema,
    DeploymentReceiptGetResultV1Schema,
    DeploymentTargetLinkResultV1Schema,
} from '@happier-dev/protocol';
import { ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { buildDeploymentFleetWorkflowDefinition } from '@happier-dev/deployments';
import { DeploymentOwnServerContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { WorkflowInvocationListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readDeploymentEnvironmentArtifactV1, readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { reloadConfiguration } from '@/configuration';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { seedCliDataKeyAuthForServer } from '../../../../packages/tests/src/testkit/cliAuth';
import { startTestDaemon } from '../../../../packages/tests/src/testkit/daemon/daemon';
import { db } from '../../../server/sources/storage/db';
import { createDeploymentSocketHome } from '../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { automationRoutes } from '../../../server/sources/app/api/routes/automations/automationRoutes';
import { registerPeerMediationGrantRoutes } from '../../../server/sources/app/api/routes/machines/peer/mediation/registerPeerMediationGrantRoutes';
import { createAccountTokenForTests } from '../../../server/sources/testkit/lightSqliteHarness';
import { createProjectAccountSnapshotMutation } from '@/workspaces/projectAccountRows';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readS0ControllerCredentials } from './deploymentDaemonIngress.composed.testkit';
import { createOwnServerDockerBoundary } from './targets/ownServer/ownServerDeployment.testkit';

describe.skipIf(process.platform !== 'linux')('E2EE split folder Compose deployment', () => {
    let home: Awaited<ReturnType<typeof createDeploymentSocketHome>> | undefined;
    let workflowFeatures: ReturnType<typeof createEnvKeyScope> | undefined;
    const processes: Awaited<ReturnType<typeof startTestDaemon>>[] = [];
    afterEach(async () => {
        const stopped = await Promise.allSettled(processes.splice(0).map(process => process.stop()));
        const finishedHome = home;
        home = undefined;
        try {
            await finishedHome?.close();
        } finally {
            workflowFeatures?.restore();
            workflowFeatures = undefined;
        }
        for (const result of stopped) if (result.status === 'rejected') throw result.reason;
    });

    it.each([
        { topology: 'split builder', lateJoin: false, changeWhileJoining: false },
        { topology: 'two successive late servers', lateJoin: true, changeWhileJoining: false },
        { topology: 'changed folder during join', lateJoin: true, changeWhileJoining: true },
        { topology: 'off-link builder followed by two exact joins', lateJoin: true, changeWhileJoining: false, offLink: 'runner-first' },
        { topology: 'off-link builder joining directly', lateJoin: true, changeWhileJoining: false, offLink: 'builder-first' },
        { topology: 'builder still on the link after the original folder is lost', lateJoin: true, changeWhileJoining: false, joinFirst: true },
    ])('serves the captured mount through redeploy and retained rollback with a $topology', async ({ lateJoin, changeWhileJoining, joinFirst, offLink }) => {
        const workflowJoin = lateJoin && !changeWhileJoining;
        if (workflowJoin) {
            workflowFeatures = createEnvKeyScope(['HAPPIER_FEATURE_WORKFLOWS__ENABLED', 'HAPPIER_FEATURE_AUTOMATIONS__ENABLED']);
            workflowFeatures.patch({ HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' });
        }
        const socketHome = await createDeploymentSocketHome({ encryptionMode: 'e2ee', enrollPqAccount: true, requireE2ee: true,
            configureApp: app => {
                registerPeerMediationGrantRoutes(app);
                if (workflowJoin) automationRoutes(app);
            },
            prepareMachineContent: (encryptionKey, metadata) => createMachineContentCodec({ encryptionMode: 'e2ee',
                encryptionKey, encryptionVariant: 'dataKey' }).encodeStored(metadata) });
        home = socketHome;
        const { baseDir, baseUrl, serverId, accountId, encryption } = socketHome;
        if (encryption?.type !== 'dataKey' || !encryption.contentRoot) throw new Error('Expected the enrolled fixture Account');
        const { machineKey, publicKey, contentRoot } = encryption;
        const credentials = readS0ControllerCredentials(socketHome);
        const observation = await observeServerFeaturesSnapshot({ serverUrl: baseUrl, token: credentials.token });
        const descriptor = observation.status === 'ready' && observation.provenance === 'authenticated'
            ? observation.features.homeConnectionDescriptor : undefined;
        if (descriptor?.homeServerIdentityId !== serverId) throw new Error('The fixture Home omitted its authenticated identity');

        const startMachine = async (label: string) => {
            const directory = join(baseDir, label);
            const happyHomeDir = join(directory, 'happier');
            const dockerDir = join(directory, 'docker');
            const docker = await createOwnServerDockerBoundary(dockerDir, { engineId: randomUUID() });
            const token = await createAccountTokenForTests(accountId, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
            const seeded = await seedCliDataKeyAuthForServer({ cliHome: happyHomeDir, serverUrl: baseUrl, token,
                machineKey, publicKey, contentRoot });
            // Bind the profile exactly as after a normal sign-in. Each daemon then registers its own installation.
            const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
            try {
                scope.patch({ HAPPIER_HOME_DIR: happyHomeDir, HAPPIER_SERVER_URL: baseUrl, HAPPIER_ACTIVE_SERVER_ID: seeded.serverId });
                reloadConfiguration();
                await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: seeded.serverId, observation: 'exact' });
            } finally {
                scope.restore();
                reloadConfiguration();
            }
            const daemon = await startTestDaemon({ testDir: directory, happyHomeDir, requireMachineControlReady: true, env: {
                CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_HOME_DIR: happyHomeDir,
                HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl, HAPPIER_ACTIVE_SERVER_ID: seeded.serverId,
                HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_HOME_CARRIER_POLICY: 'automatic', HAPPIER_IROH_RELAY_POLICY: 'disabled',
                NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS, PATH: `${dockerDir}${delimiter}${process.env.PATH ?? ''}`,
            } });
            processes.push(daemon);
            const machine = await db.machine.findUniqueOrThrow({ where: { id: seeded.machineId },
                select: { id: true, accountId: true, installationId: true } });
            if (!machine.installationId || machine.accountId !== accountId) throw new Error(`Wrong Machine registered for ${label}`);
            return { machineId: machine.id, installationId: machine.installationId, directory, happyHomeDir, docker };
        };
        const controller = await startMachine('runner-a');
        const builder = lateJoin && !offLink ? controller : await startMachine('builder');
        const runners = [controller];
        if (!lateJoin) runners.push(await startMachine('runner-b'));
        const placements = () => runners.map(({ machineId, installationId }) => ({ machineId, installationId }));

        const folder = join(builder.directory, 'source');
        const marker = 'server.conf';
        await mkdir(folder);
        await writeFile(join(folder, 'Dockerfile'), 'FROM scratch\n');
        await writeFile(join(folder, 'compose.yaml'), JSON.stringify({ services: { web: { build: { context: '.' },
            ...(lateJoin ? { healthcheck: { test: ['CMD', 'true'] } } : {}),
            volumes: [{ type: 'bind', source: `./${marker}`, target: '/app/server.conf', read_only: true }],
        } } }));
        await writeFile(join(folder, marker), 'captured A\n');
        const registerBuild = async (revision: string) => {
            const image = await builder.docker.registerBuildResult('web', revision);
            // The Docker substitute resolves archive descriptors from registered
            // image metadata. The real runner must still load and tag the archive.
            await Promise.all(runners.filter(runner => runner !== builder).map(runner => runner.docker.registerImage('web', revision, { archiveLoadOnly: true })));
            return image;
        };
        const firstImage = await registerBuild('split-folder-a');

        const personProfile = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
        try {
            personProfile.patch({ HAPPIER_HOME_DIR: join(baseDir, 'person'), HAPPIER_SERVER_URL: baseUrl, HAPPIER_ACTIVE_SERVER_ID: serverId });
            reloadConfiguration();
            await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: serverId, observation: 'exact', createIfMissing: true });
            const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
                externalActionClient: true, machineId: controller.machineId, serverId, serverIdentityId: serverId, serverApiUrl: baseUrl });
            const invoke = async (actionId: ActionId, input: unknown, workflowTarget = false) => {
                const result = await executor.execute(actionId, input, { surface: 'cli', serverId,
                    ...(workflowTarget ? { externalActionTarget: { kind: 'machine', machineId: controller.machineId,
                        project: { machineId: controller.machineId, directory: controller.directory } } } : {}),
                    actionRequestId: randomUUID(), authority: 'present_user', presentUserConfirmation: { actionId } });
                if (!result.ok) {
                    const cause = result.failureCause;
                    const receiptFailure = DeploymentExecutionFailureDetailsV1Schema.safeParse(result.details);
                    const failure = receiptFailure.success ? receiptFailure.data.failure : undefined;
                    const knownCause = cause && !('kind' in cause) ? cause : undefined;
                    const diagnostic = [failure?.phase, failure?.failureCause?.errorCode, cause?.phase, cause?.errorCode,
                        cause?.httpStatus, knownCause?.nativeErrorCode, knownCause?.nativeErrorReason].filter(value => value != null).join(', ');
                    const dockerFailures = await Promise.all([builder, ...runners].map(machine => machine.docker.readFailures()));
                    throw new Error(`${actionId}: ${result.errorCode}${diagnostic ? ` (${diagnostic})` : ''} ${JSON.stringify(dockerFailures)}`);
                }
                return result.result;
            };
            const settle = async (actionId: ActionId, input: unknown, workflowTarget = false) => {
                const output = await invoke(actionId, input, workflowTarget);
                const parsed = ActionApprovalRequestCreatedResultSchema.safeParse(output);
                if (!parsed.success) return output;
                const { artifactId } = parsed.data;
                await invoke('approval.request.decide', { artifactId, decision: 'approve' });
                const opened = getActionSpec('approval.request.get').outputSchema?.parse(await invoke('approval.request.get', { artifactId }));
                if (!opened || typeof opened !== 'object' || !('request' in opened)) throw new Error('Expected a decided approval');
                const { execution } = ApprovalRequestPublicSettlementSchema.parse(opened.request);
                if (!execution.ok) throw new Error(`${actionId} approval execution: ${execution.errorCode}`);
                return execution.result;
            };
            const sourceResponse = await fetch(`${baseUrl}/v1/projects/sources`, { method: 'POST',
                headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ serverId, requestKey: randomUUID(), name: 'Split folder', audience: [] }),
            });
            const source = ProjectSourcesCreateOutputV1Schema.parse(await sourceResponse.json());
            if (!source.ok) throw new Error(source.error);
            const workspaceId = randomUUID();
            const checkout = await runWithServerHttpBaseUrl(baseUrl, () => createProjectAccountSnapshotMutation({ credentials, serverId })(snapshot => ({
                ...snapshot, workspaceRefs: [...snapshot.workspaceRefs, { id: workspaceId, serverId, machineId: builder.machineId,
                    rootPath: folder, createdAtMs: Date.now() }],
            })));
            expect(checkout.status).toBe('applied');
            const environment = DeploymentEnvironmentCreateResultV1Schema.parse(await settle(DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, {
                serverId, projectSourceId: source.source.id, requestKey: randomUUID(), name: 'Split folder', protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: controller.machineId, buildMachineId: builder.machineId,
                // An exact join settles a receipt too. Retain the first release after the subsequent Deploy.
                retainPreviousDeployments: lateJoin ? 6 : 1, definition: { from: 'folder', workspaceId,
                    compose: { path: 'compose.yaml', profiles: [], services: ['web'] } },
                firstTargetLink: { machines: placements() },
            }));
            if (!environment.ok) throw new Error(environment.error);
            const address = { serverId, environmentId: environment.environmentId };
            const readEnvironment = async () => {
                const detail = DeploymentEnvironmentGetResultV1Schema.parse(await invoke(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address));
                if (!detail.ok) throw new Error(detail.error);
                return detail;
            };
            let { environment: { runtimeTargetLinkId } } = await readEnvironment();
            if (!runtimeTargetLinkId) throw new Error('Expected the saved runtime target');
            const deploy = (options?: { onFailure: 'rollbackAll' }) => settle(DEPLOYMENT_DEPLOY_ACTION_ID_V1, {
                ...address, targetLinkId: runtimeTargetLinkId, requestKey: randomUUID(), ...options,
            });
            const enableStartFirst = async () => {
                const { environment: { revision, contentArtifactId, contentHeaderVersion, contentBodyVersion } } = await readEnvironment();
                if (contentArtifactId === null) throw new Error('Expected the saved environment content');
                const updated = DeploymentEnvironmentUpdateResultV1Schema.parse(await settle(DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1, {
                    ...address, expectedRevision: revision, contentArtifactId, contentHeaderVersion, contentBodyVersion,
                    patch: { ownServer: { rollout: 'startFirst' } },
                }));
                if (!updated.ok) throw new Error(updated.error);
            };
            if (changeWhileJoining) await enableStartFirst();

            const requireServing = async (output: unknown, contents: string, imageDigest: string, servingDeploymentId?: string) => {
                const receipt = DeploymentReceiptResultV1Schema.parse(output);
                if (!receipt.ok || !('deploymentId' in receipt)) throw new Error('Expected a settled deployment receipt');
                const opened = DeploymentReceiptGetResultV1Schema.parse(await invoke(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
                    { ...address, deploymentId: receipt.deploymentId }));
                if (!opened.ok) throw new Error(opened.error);
                expect(receipt.state, JSON.stringify(opened.failureSummary)).toBe('succeeded');
                expect((await readEnvironment()).targetLinks).toContainEqual(expect.objectContaining({ id: runtimeTargetLinkId,
                    activeDeploymentId: servingDeploymentId ?? receipt.deploymentId,
                    members: expect.arrayContaining(placements().map(member => expect.objectContaining({ ...member, state: 'active' }))) }));
                for (const runner of runners) {
                    expect(await runner.docker.readRunningImageConfig('web')).toBe(imageDigest);
                    const activation = (await runner.docker.readInvocations()).findLast(call => call.args[0] === 'compose' && call.args.includes('up'));
                    const flag = activation?.args.indexOf('--project-directory') ?? -1;
                    const releaseFolder = flag >= 0 ? activation?.args[flag + 1] : undefined;
                    if (!releaseFolder) throw new Error('Native activation omitted the captured source folder');
                    const custodyPath = relative(runner.happyHomeDir, releaseFolder);
                    expect(custodyPath && !isAbsolute(custodyPath) && custodyPath !== '..' && !custodyPath.startsWith(`..${sep}`)).toBe(true);
                    expect(await readFile(join(releaseFolder, marker), 'utf8')).toBe(contents);
                }
                return receipt.deploymentId;
            };

            const first = await requireServing(await deploy(), 'captured A\n', firstImage.configDigest);
            const firstActivation = (await builder.docker.readInvocations()).findLast(call => call.args[0] === 'compose' && call.args.includes('up'));
            const projectFlag = firstActivation?.args.indexOf('--project-directory') ?? -1;
            const firstProjectDirectory = projectFlag >= 0 ? firstActivation?.args[projectFlag + 1] : undefined;
            if (joinFirst && !firstProjectDirectory) throw new Error('Expected the original builder runtime folder');
            await writeFile(join(folder, marker), 'captured B\n');
            for (const runner of runners.filter(runner => runner !== builder)) {
                expect((await runner.docker.readInvocations()).some(call => call.args[0] === 'image' && call.args[1] === 'load')).toBe(true);
            }
            const secondImage = await registerBuild('split-folder-b');
            const second = joinFirst ? first : await requireServing(await deploy(), 'captured B\n', secondImage.configDigest);
            if (!joinFirst) expect(second).not.toBe(first);
            await writeFile(join(folder, marker), 'working tree only\n');
            let expectedBuilds = joinFirst ? 1 : 2;
            if (lateJoin) {
                const startJoiningMachine = async (label: string) => {
                    const runner = await startMachine(label);
                    runners.push(runner);
                    await runner.docker.registerImage('web', 'split-folder-a', { archiveLoadOnly: true });
                    await runner.docker.registerImage('web', 'split-folder-b', { archiveLoadOnly: true });
                    return runner;
                };
                const replaceMembership = async (runner: Awaited<ReturnType<typeof startJoiningMachine>>) => {
                    const before = await readEnvironment();
                    const link = before.targetLinks.find(link => link.id === runtimeTargetLinkId);
                    if (!link) throw new Error('Expected the serving runtime target');
                    const replacement = DeploymentTargetLinkResultV1Schema.parse(await settle(DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, {
                        ...address, targetId: 'own-server', targetKind: 'ownServer', role: 'runtime', replacesLinkId: link.id,
                        expectedRevision: before.environment.revision, expectedTargetLinkRevision: link.revision,
                        machines: placements(), requestKey: randomUUID(),
                    }));
                    if (!replacement.ok) throw new Error(replacement.error);
                    runtimeTargetLinkId = replacement.targetLinkId;
                    const bindings = DeploymentBindingsSetResultV1Schema.parse(await settle(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, {
                        ...address, expectedRevision: replacement.revision, set: [], remove: [],
                    }));
                    if (!bindings.ok) throw new Error(bindings.error);
                    expect((await readEnvironment()).targetLinks).toContainEqual(expect.objectContaining({ id: runtimeTargetLinkId,
                        activeDeploymentId: second, members: expect.arrayContaining([expect.objectContaining({
                            machineId: runner.machineId, installationId: runner.installationId, state: 'joining',
                        })]) }));
                };
                const runner = offLink === 'builder-first' ? builder : await startJoiningMachine('runner-b');
                if (runner === builder) runners.push(builder);
                if (!changeWhileJoining) {
                    const selectedRelease = joinFirst ? first : second;
                    const metadata = DeploymentReceiptGetResultV1Schema.parse(await invoke(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
                        { ...address, deploymentId: selectedRelease }));
                    if (!metadata.ok) throw new Error(metadata.error);
                    const artifacts = createCredentialedAccountArtifactStore(credentials);
                    const readOwnServerRelease = async (deployment: typeof metadata.deployment) => {
                        const { contentArtifactId } = deployment;
                        if (!contentArtifactId) throw new Error('Expected a visible release artifact');
                        const opened = readDeploymentReceiptArtifactV1({ ...deployment, contentArtifactId },
                            await runWithServerHttpBaseUrl(baseUrl, () => artifacts.read(contentArtifactId)));
                        if (!opened.ok) throw new Error(opened.error);
                        return DeploymentOwnServerContentV1Schema.parse(opened.content);
                    };
                    const serving = await readOwnServerRelease(metadata.deployment);
                    const joinServing = async (joining: Awaited<ReturnType<typeof startJoiningMachine>>) => {
                        const before = await readEnvironment();
                        const link = before.targetLinks.find(link => link.id === runtimeTargetLinkId);
                        if (link?.source.kind !== 'host') throw new Error('Expected the serving host runtime target');
                        const existingRunners = runners.filter(member => member !== joining);
                        const containerIds = await Promise.all(existingRunners.map(member => member.docker.readContainerIds()));
                        const { contentArtifactId } = before.environment;
                        if (!contentArtifactId) throw new Error('Expected the saved Environment artifact');
                        const artifact = await runWithServerHttpBaseUrl(baseUrl, () => artifacts.read(contentArtifactId));
                        if (!artifact) throw new Error('Expected the saved Environment artifact');
                        const opened = readDeploymentEnvironmentArtifactV1(before.environment, artifact);
                        if (!opened.ok) throw new Error(opened.error);
                        const runId = randomUUID();
                        const workflow = buildDeploymentFleetWorkflowDefinition({
                            serverId, environment: { environment: before.environment, content: opened.content,
                                contentStorageMode: artifact.encryptionMode, targetLinks: before.targetLinks.map(targetLink => ({ targetLink })) },
                            runtimeLink: { ...link, source: link.source }, requestId: runId,
                            change: { kind: 'add', member: { machineId: joining.machineId, installationId: joining.installationId },
                                sourceIntent: serving.sourceIntent },
                        });
                        await settle('workflow.run.start', { runId, executionTarget: { kind: 'session' },
                            source: { kind: 'inline', definition: workflow.definition }, inputs: workflow.inputs }, true);
                        const wait = WorkflowRunWaitResultV1Schema.parse(await invoke('workflow.run.wait', { runId, timeoutSeconds: 60 }, true));
                        const invocations = WorkflowInvocationListResultV1Schema.parse(
                            await invoke('workflow.run.invocations.list', { runId, includeContent: true }, true));
                        const deployment = invocations.invocationDetails?.find(detail => detail.progress.invocationPath.blockId === 'deploy');
                        expect(wait, JSON.stringify(deployment?.progress)).toMatchObject({
                            observation: 'terminal', run: { id: runId, state: 'succeeded' },
                        });
                        runtimeTargetLinkId = (await readEnvironment()).environment.runtimeTargetLinkId;
                        const joinId = await requireServing(deployment?.progress.result,
                            joinFirst ? 'captured A\n' : 'captured B\n', joinFirst ? firstImage.configDigest : secondImage.configDigest, selectedRelease);
                        if (joinFirst) {
                            const receipt = DeploymentReceiptGetResultV1Schema.parse(await invoke(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
                                { ...address, deploymentId: joinId }));
                            if (!receipt.ok) throw new Error(receipt.error);
                            expect(receipt.deployment.predecessorDeploymentId).toBe(first);
                            const joinContent = await readOwnServerRelease(receipt.deployment);
                            expect(joinContent.sourceIntent).toEqual(serving.sourceIntent);
                            expect(joinContent.images).toEqual(serving.images);
                            const archive = joinContent.servingFolderSnapshot;
                            if (!archive) throw new Error('Expected the successful join to capture the serving folder');
                            expect((await stat(archive.holder.path)).size).toBe(archive.sizeBytes);
                        }
                        expect(await Promise.all(existingRunners.map(member => member.docker.readContainerIds()))).toEqual(containerIds);
                    };
                    await joinServing(runner);
                    if (offLink === 'runner-first') {
                        runners.push(builder);
                        await joinServing(builder);
                    }
                    if (offLink) {
                        const calls = await builder.docker.readInvocations();
                        expect(calls.filter(call => call.args[0] === 'buildx' && call.args[1] === 'bake'
                            && !call.args.includes('--print'))).toHaveLength(2);
                        return;
                    }
                    if (!joinFirst) {
                        await joinServing(await startJoiningMachine('runner-c'));
                        await enableStartFirst();
                    }
                } else {
                    await replaceMembership(runner);
                }
                const thirdImage = await registerBuild('split-folder-c');
                expectedBuilds++;
                const third = await requireServing(await deploy(), 'working tree only\n', thirdImage.configDigest);
                if (changeWhileJoining) {
                    const activations = (await runner.docker.readInvocations()).filter(call => call.args[0] === 'compose' && call.args.includes('up'));
                    const restore = activations[0];
                    const flag = restore?.args.indexOf('--project-directory') ?? -1;
                    const releaseFolder = flag >= 0 ? restore?.args[flag + 1] : undefined;
                    if (!releaseFolder || activations.length < 2) throw new Error('Expected serving restore before candidate activation');
                    expect(await readFile(join(releaseFolder, marker), 'utf8')).toBe('captured B\n');
                }
                if (joinFirst) {
                    // Simulate the recorded missing retained root while the original
                    // builder is on the link and the successful A join is retained.
                    await rename(firstProjectDirectory!, join(builder.directory, 'removed-retained-source'));
                }
                if (!changeWhileJoining && !joinFirst) {
                    await writeFile(join(folder, marker), 'unhealthy candidate\n');
                    const unhealthy = await registerBuild('split-folder-unhealthy');
                    expectedBuilds++;
                    // Let A and B activate first so rollbackAll must actually restore B.
                    const last = runners.at(-1)!;
                    await last.docker.failImageHealth(unhealthy.configDigest);
                    await expect(deploy({ onFailure: 'rollbackAll' })).rejects.toThrow(/deployment_health_check_failed/);
                    expect((await readEnvironment()).targetLinks).toContainEqual(expect.objectContaining({
                        id: runtimeTargetLinkId, activeDeploymentId: third,
                    }));
                    for (const runner of runners) {
                        expect(await runner.docker.readRunningImageConfig('web')).toBe(thirdImage.configDigest);
                        const ids = await runner.docker.readContainerIds();
                        expect(ids).toHaveLength(1);
                        const [container] = JSON.parse(execFileSync(runner.docker.executablePath, ['inspect', '--type', 'container', ...ids],
                            { encoding: 'utf8' })) as Array<{ Config: { Labels: Record<string, string> } }>;
                        // This Docker fixture records the active Compose project directory and named volumes.
                        // The service binds server.conf relative to that directory.
                        const source = container?.Config.Labels['com.docker.compose.project.working_dir'];
                        if (!source) throw new Error('Expected the recorded running release folder');
                        expect(await readFile(join(source, marker), 'utf8')).toBe('working tree only\n');
                    }
                }
            }
            await requireServing(await settle(DEPLOYMENT_ROLLBACK_ACTION_ID_V1, { ...address, deploymentId: first,
                requestKey: randomUUID() }), 'captured A\n', firstImage.configDigest);
            if (!lateJoin) expect(await builder.docker.readContainerIds()).toEqual([]);
            const build = (call: { args: readonly string[] }) => call.args[0] === 'buildx' && call.args[1] === 'bake' && !call.args.includes('--print');
            expect((await builder.docker.readInvocations()).filter(build)).toHaveLength(expectedBuilds);
            for (const runner of runners.filter(runner => runner !== builder)) expect((await runner.docker.readInvocations()).filter(build)).toEqual([]);
        } finally {
            personProfile.restore();
            reloadConfiguration();
        }
    }, 0);
});
