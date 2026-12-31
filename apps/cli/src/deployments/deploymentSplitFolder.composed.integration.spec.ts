import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestPublicSettlementSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import {
    DEPLOYMENT_DEPLOY_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentEnvironmentCreateResultV1Schema,
    DeploymentEnvironmentGetResultV1Schema,
    DeploymentReceiptResultV1Schema,
} from '@happier-dev/protocol';
import { ProjectSourcesCreateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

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
import { registerPeerMediationGrantRoutes } from '../../../server/sources/app/api/routes/machines/peer/mediation/registerPeerMediationGrantRoutes';
import { createAccountTokenForTests } from '../../../server/sources/testkit/lightSqliteHarness';
import { createProjectAccountSnapshotMutation } from '@/workspaces/projectAccountRows';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readS0ControllerCredentials } from './deploymentDaemonIngress.composed.testkit';
import { createOwnServerDockerBoundary } from './targets/ownServer/ownServerDeployment.testkit';

describe.skipIf(process.platform !== 'linux')('E2EE split folder Compose deployment', () => {
    let home: Awaited<ReturnType<typeof createDeploymentSocketHome>> | undefined;
    const processes: Awaited<ReturnType<typeof startTestDaemon>>[] = [];
    afterAll(async () => {
        const stopped = await Promise.allSettled(processes.map(process => process.stop()));
        await home?.close();
        for (const result of stopped) if (result.status === 'rejected') throw result.reason;
    });

    it('serves the builder’s captured mount on both runners through redeploy and retained rollback', async () => {
        const socketHome = await createDeploymentSocketHome({ encryptionMode: 'e2ee', enrollPqAccount: true, requireE2ee: true,
            configureApp: app => registerPeerMediationGrantRoutes(app),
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
        const builder = await startMachine('builder');
        const controller = await startMachine('runner-a');
        const runners = [controller, await startMachine('runner-b')];
        expect(new Set([builder, ...runners].map(machine => machine.installationId)).size).toBe(3);

        const folder = join(builder.directory, 'source');
        const marker = 'server.conf';
        await mkdir(folder);
        await writeFile(join(folder, 'Dockerfile'), 'FROM scratch\n');
        await writeFile(join(folder, 'compose.yaml'), JSON.stringify({ services: { web: { build: { context: '.' },
            volumes: [{ type: 'bind', source: `./${marker}`, target: '/app/server.conf', read_only: true }],
        } } }));
        await writeFile(join(folder, marker), 'captured A\n');
        const registerBuild = async (revision: string) => {
            const image = await builder.docker.registerBuildResult('web', revision);
            // The Docker substitute resolves archive descriptors from registered
            // image metadata. The real runner must still load and tag the archive.
            await Promise.all(runners.map(runner => runner.docker.registerImage('web', revision, { archiveLoadOnly: true })));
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
            const invoke = async (actionId: ActionId, input: unknown) => {
                const result = await executor.execute(actionId, input, { surface: 'cli', serverId,
                    actionRequestId: randomUUID(), authority: 'present_user', presentUserConfirmation: { actionId } });
                if (!result.ok) {
                    const cause = result.failureCause;
                    const diagnostic = [cause?.phase, cause?.errorCode, cause?.httpStatus, cause?.nativeErrorCode, cause?.nativeErrorReason].filter(value => value != null).join(', ');
                    const dockerFailures = await Promise.all([builder, ...runners].map(machine => machine.docker.readFailures()));
                    throw new Error(`${actionId}: ${result.errorCode}${diagnostic ? ` (${diagnostic})` : ''} ${JSON.stringify(dockerFailures)}`);
                }
                return result.result;
            };
            const settle = async (actionId: ActionId, input: unknown) => {
                const output = await invoke(actionId, input);
                const parsed = ActionApprovalRequestCreatedResultSchema.safeParse(output);
                if (!parsed.success) return output;
                const { artifactId } = parsed.data;
                await invoke('approval.request.decide', { artifactId, decision: 'approve' });
                const opened = getActionSpec('approval.request.get').outputSchema.parse(await invoke('approval.request.get', { artifactId }));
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
                retainPreviousDeployments: 1, definition: { from: 'folder', workspaceId,
                    compose: { path: 'compose.yaml', profiles: [], services: ['web'] } },
                firstTargetLink: { machines: runners.map(({ machineId, installationId }) => ({ machineId, installationId })) },
            }));
            if (!environment.ok) throw new Error(environment.error);
            const address = { serverId, environmentId: environment.environmentId };
            const readEnvironment = async () => {
                const detail = DeploymentEnvironmentGetResultV1Schema.parse(await invoke(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address));
                if (!detail.ok) throw new Error(detail.error);
                return detail;
            };
            const { environment: { runtimeTargetLinkId } } = await readEnvironment();
            if (!runtimeTargetLinkId) throw new Error('Expected the saved two-Machine runtime target');
            const deploy = () => settle(DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...address, targetLinkId: runtimeTargetLinkId, requestKey: randomUUID() });

            const requireServing = async (output: unknown, contents: string, imageDigest: string) => {
                const receipt = DeploymentReceiptResultV1Schema.parse(output);
                if (!receipt.ok || !('deploymentId' in receipt)) throw new Error('Expected a settled deployment receipt');
                expect(receipt.state).toBe('succeeded');
                expect((await readEnvironment()).targetLinks).toContainEqual(expect.objectContaining({ id: runtimeTargetLinkId,
                    activeDeploymentId: receipt.deploymentId }));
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
            await writeFile(join(folder, marker), 'captured B\n');
            for (const runner of runners) {
                expect((await runner.docker.readInvocations()).some(call => call.args[0] === 'image' && call.args[1] === 'load')).toBe(true);
            }
            const secondImage = await registerBuild('split-folder-b');
            expect(await requireServing(await deploy(), 'captured B\n', secondImage.configDigest)).not.toBe(first);
            await writeFile(join(folder, marker), 'working tree only\n');
            await requireServing(await settle(DEPLOYMENT_ROLLBACK_ACTION_ID_V1, { ...address, deploymentId: first,
                requestKey: randomUUID() }), 'captured A\n', firstImage.configDigest);
            expect(await builder.docker.readContainerIds()).toEqual([]);
            const build = (call: { args: readonly string[] }) => call.args[0] === 'buildx' && call.args[1] === 'bake' && !call.args.includes('--print');
            expect((await builder.docker.readInvocations()).filter(build)).toHaveLength(2);
            for (const runner of runners) expect((await runner.docker.readInvocations()).filter(build)).toEqual([]);
        } finally {
            personProfile.restore();
            reloadConfiguration();
        }
    }, 0);
});
