import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '@/api/api';
import { createPrivateServicePublicationSettlementForHost } from './targets/ownServer/privateServicePublicationHost';
import { createOwnServerDomainNative } from './targets/ownServer/ownServerDomainNative';
import { resolvePrivateServiceExportAdmissionForHost } from './targets/ownServer/privateServiceReference';
import { createDeploymentBackupConfigureForHost } from './actions/backupConfigureForHost';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentBackupConfigureInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';

vi.mock('@/daemon/identity/store', () => ({
    readInstallationIdentityIfExistsSync: () => ({
        installationId: 'inst-1',
        publicKey: Buffer.alloc(32, 1).toString('base64url'),
        privateKey: Buffer.alloc(64, 2).toString('base64url'),
    }),
}));

vi.mock('@happier-dev/cli-common/machineSetup', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/cli-common/machineSetup')>();
    return {
        ...actual,
        observeNativeCaddyContainer: vi.fn(async () => ({
            status: 'ready' as const,
            containerId: 'caddy-1',
            containerName: 'caddy',
            adminSocketPath: '/tmp/caddy.sock',
            networkNames: ['app_default'],
            servers: [{ serverId: 'srv-public', listen: [':443'], tls: true, automaticHttpsDisabled: false, endpoints: [] }],
            containerOrigins: [],
        })),
    };
});

afterEach(() => {
    vi.restoreAllMocks();
});

const ownCredentials = {
    token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
    encryption: null,
};

const fakeAuthorization = {
    token: 'requester-token',
    binding: {
        actionId: 'deployments.deploy',
        accountId: 'requester-account',
        custodianAccountId: 'owner',
        requestId: 'req-1',
        serverIdentityId: 'srv-1',
    },
} as never;

describe('deployments Pattern-2 readMachine reuse (PERF-DEPLOY-APICLIENT-1206)', () => {
    it('Lead 1 (privateServicePublicationHost): reuses host.readMachine (1->0 ApiClient.create), falls back without it, and isolates requester auth', async () => {
        const fakeApi = { getMachine: vi.fn(async () => null) };
        const createSpy = vi.spyOn(ApiClient, 'create').mockResolvedValue(fakeApi as never);
        const getRequesterSpy = vi.spyOn(ApiClient, 'getRequesterMachine').mockResolvedValue(null);
        const readMachine = vi.fn(async () => null);
        const signal = new AbortController().signal;

        const baseInput = {
            environment: createDeploymentEnvironmentDetailV1(),
            render: { review: { services: [] } },
            installationId: 'inst-1',
            context: { operation: { operationId: 'op-1' } },
            signal,
            docker: { run: vi.fn() },
        } as never;

        // 1. With host.readMachine: 0 ApiClient.create
        const withReader = createPrivateServicePublicationSettlementForHost({
            credentials: ownCredentials,
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'm-1',
            readMachine,
        } as never);
        await expect(withReader({ actionId: 'deployments.deploy', context: {} } as never, baseInput))
            .rejects.toMatchObject({ code: 'private_scope_unenforceable' });
        expect(readMachine).toHaveBeenCalledTimes(1);
        expect(readMachine).toHaveBeenCalledWith('m-1', { signal });
        expect(createSpy, 'host.readMachine eliminates ApiClient.create in privateServicePublicationHost').toHaveBeenCalledTimes(0);

        // 2. Requester-authorized call: uses ApiClient.getRequesterMachine, never host.readMachine or ApiClient.create
        await expect(withReader({ actionId: 'deployments.deploy', context: { externalActionExecutionAuthorization: fakeAuthorization } } as never, baseInput))
            .rejects.toMatchObject({ code: 'private_scope_unenforceable' });
        expect(getRequesterSpy).toHaveBeenCalledTimes(1);
        expect(readMachine).toHaveBeenCalledTimes(1);
        expect(createSpy).toHaveBeenCalledTimes(0);

        // 3. Direct caller without host.readMachine: falls back to ApiClient.create (1 call)
        const withoutReader = createPrivateServicePublicationSettlementForHost({
            credentials: ownCredentials,
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'm-1',
        });
        await expect(withoutReader({ actionId: 'deployments.deploy', context: {} } as never, baseInput))
            .rejects.toMatchObject({ code: 'private_scope_unenforceable' });
        expect(createSpy).toHaveBeenCalledTimes(1);
    });

    it('Lead 2 (ownServerDomainNative): reuses host.readMachine (1->0 ApiClient.create), falls back without it, and isolates requester auth', async () => {
        const fakeApi = { getMachine: vi.fn(async () => null) };
        const createSpy = vi.spyOn(ApiClient, 'create').mockResolvedValue(fakeApi as never);
        const getRequesterSpy = vi.spyOn(ApiClient, 'getRequesterMachine').mockResolvedValue(null);
        const readMachine = vi.fn(async () => null);

        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.id = 'env-1';
        detail.environment.serverId = 'srv-1';
        detail.environment.telemetryMachineId = 'm-1';
        detail.targetLinks[0]!.targetLink.id = 'link-1';
        detail.targetLinks[0]!.targetLink.targetKind = 'ownServer';
        detail.targetLinks[0]!.targetLink.members = [{ machineId: 'm-1', installationId: 'inst-1', state: 'active' }] as never;

        const fakeDocker = {
            engineId: 'eng-1',
            engineKind: 'linux-daemon',
            engineRootless: false,
            run: vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
        };
        const fakeService = {
            kind: 'environment',
            environmentId: 'env-1',
            composeService: 'web',
            machineId: 'm-1',
            readNativeDocker: async () => fakeDocker,
            readNativeContainers: () => [{ service: 'web', containerName: 'web-1', networkNames: ['app_default'] }],
        };

        const job = {
            v: 1,
            kind: 'domainReview' as const,
            actionId: 'deployments.domains.add' as const,
            machineId: 'm-1',
            installationId: 'inst-1',
            expectedDomainRevision: 1,
            telemetryMachineId: 'm-1',
            telemetryApp: { environmentId: 'env-1', serviceName: 'web' },
            input: {
                serverId: 'srv-1',
                environmentId: 'env-1',
                targetLinkId: 'link-1',
                domainId: 'dom-1',
                content: {
                    hostname: 'telemetry.example.com',
                    target: { kind: 'telemetry' },
                },
            },
        } as never;

        const baseHost = {
            credentials: ownCredentials,
            serverId: 'srv-1',
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'm-1',
            acquirePluginRuntimeRegistryLease: async () => ({
                registry: { projectManagedServices: { listProjectServices: () => [fakeService] } },
                release: async () => {},
            }) as never,
            open: async () => null,
            readEnvironment: async () => detail,
            readReceipt: async () => { throw new Error('unused'); },
        };

        // 1. With host.readMachine: 0 ApiClient.create
        const nativeWithReader = createOwnServerDomainNative({ ...baseHost, readMachine } as never);
        await nativeWithReader(job, {});
        expect(readMachine).toHaveBeenCalledTimes(1);
        expect(readMachine).toHaveBeenCalledWith('m-1', { signal: expect.any(AbortSignal) });
        expect(createSpy, 'host.readMachine eliminates ApiClient.create in ownServerDomainNative').toHaveBeenCalledTimes(0);

        // 2. Requester-authorized call: uses ApiClient.getRequesterMachine, never host.readMachine or ApiClient.create
        await nativeWithReader(job, { externalActionExecutionAuthorization: fakeAuthorization });
        expect(getRequesterSpy).toHaveBeenCalledTimes(1);
        expect(readMachine).toHaveBeenCalledTimes(1);
        expect(createSpy).toHaveBeenCalledTimes(0);

        // 3. Direct caller without host.readMachine: falls back to ApiClient.create (1 call)
        const nativeWithoutReader = createOwnServerDomainNative(baseHost);
        await nativeWithoutReader(job, {});
        expect(createSpy).toHaveBeenCalledTimes(1);
    });

    it('Lead 3 (privateServiceReference): reuses host.readMachine (1->0 ApiClient.create), falls back without it, and isolates requester auth', async () => {
        const fakeApi = { getMachine: vi.fn(async () => null) };
        const createSpy = vi.spyOn(ApiClient, 'create').mockResolvedValue(fakeApi as never);
        const getRequesterSpy = vi.spyOn(ApiClient, 'getRequesterMachine').mockResolvedValue(null);
        const readMachine = vi.fn(async () => null);
        const signal = new AbortController().signal;

        const detail = createDeploymentEnvironmentDetailV1();
        detail.environment.id = 'env-1';
        detail.environment.runtimeTargetLinkId = detail.targetLinks[0]!.targetLink.id;
        detail.targetLinks[0]!.targetLink.members = [{ machineId: 'm-1', installationId: 'inst-1', state: 'active' }] as never;
        detail.content.ownServer = {
            ...detail.content.ownServer,
            serviceExports: [{
                key: 'db',
                service: 'db',
                containerPort: 5432,
                scheme: 'postgres',
                exposure: 'loopback',
                transport: { kind: 'iroh' },
            }],
        } as never;

        const baseInput = {
            source: { kind: 'reference' as const, environmentId: 'env-1', export: 'db', via: 'privateNetwork' as const },
            environment: detail,
            actionId: 'deployments.deploy',
            signal,
            owner: { resolveEnvironmentService: () => null, machineServiceRows: { read: vi.fn() } } as never,
            homeServerIdentityId: 'srv-1',
            installationId: 'inst-1',
            privateKey: new Uint8Array(64),
        };

        // 1. With host.readMachine: 0 ApiClient.create
        await expect(resolvePrivateServiceExportAdmissionForHost({
            ...baseInput,
            context: {},
            host: {
                credentials: ownCredentials,
                serverId: 'srv-1',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'm-1',
                readMachine,
            } as never,
        })).rejects.toMatchObject({ code: 'reference_unavailable' });
        expect(readMachine).toHaveBeenCalledTimes(1);
        expect(readMachine).toHaveBeenCalledWith('m-1', { signal });
        expect(createSpy, 'host.readMachine eliminates ApiClient.create in privateServiceReference').toHaveBeenCalledTimes(0);

        // 2. Requester-authorized call: uses ApiClient.getRequesterMachine, never host.readMachine or ApiClient.create
        await expect(resolvePrivateServiceExportAdmissionForHost({
            ...baseInput,
            context: { externalActionExecutionAuthorization: fakeAuthorization },
            host: {
                credentials: ownCredentials,
                serverId: 'srv-1',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'm-1',
                readMachine,
            } as never,
        })).rejects.toMatchObject({ code: 'reference_unavailable' });
        expect(getRequesterSpy).toHaveBeenCalledTimes(1);
        expect(readMachine).toHaveBeenCalledTimes(1);
        expect(createSpy).toHaveBeenCalledTimes(0);

        // 3. Direct caller without host.readMachine: falls back to ApiClient.create (1 call)
        await expect(resolvePrivateServiceExportAdmissionForHost({
            ...baseInput,
            context: {},
            host: {
                credentials: ownCredentials,
                serverId: 'srv-1',
                serverHttpBaseUrl: 'https://home.test',
                machineId: 'm-1',
            },
        })).rejects.toMatchObject({ code: 'reference_unavailable' });
        expect(createSpy).toHaveBeenCalledTimes(1);
    });

    it('Lead 4 (backupConfigureForHost): reuses host.readMachine (2->0 ApiClient.create) on anotherMachine setup and falls back without it', async () => {
        const fakeApi = { getMachine: vi.fn(async () => null) };
        const createSpy = vi.spyOn(ApiClient, 'create').mockResolvedValue(fakeApi as never);
        const readMachine = vi.fn(async () => null);

        const detail = createDeploymentEnvironmentDetailV1();
        const runtime = detail.targetLinks[0]!.targetLink;
        runtime.machines = ['source'];
        runtime.members = [{ machineId: 'source', installationId: 'installed-source', state: 'active' }] as never;
        detail.environment.id = 'env-1';
        detail.environment.serverId = 'home';
        detail.environment.runtimeTargetLinkId = runtime.id;
        delete detail.content.backup;
        const readEnvironmentResult = {
            ...detail,
            targetLinks: detail.targetLinks.map(({ targetLink }) => targetLink),
        };

        const input = DeploymentBackupConfigureInputV1Schema.parse({
            serverId: 'home',
            environmentId: detail.environment.id,
            expectedRevision: detail.environment.revision,
            intent: 'test',
            configuration: {
                configRevision: 1,
                destinationRef: { pluginId: 'example.storage', localId: 'sftp' },
                occurrenceId: 'reviewed',
                config: {},
                credentialBindings: [],
                ownership: { environmentId: detail.environment.id, prefix: 'owned' },
                sources: [{ kind: 'volume', sourceId: 'database-data', service: 'database', volume: 'data', consistency: 'stopDuringCopy' }],
                retention: { kind: 'keepEverything' },
            },
            destinationSetup: {
                kind: 'anotherMachine',
                machineId: 'receiver',
                expectedInstallationId: 'installed-receiver',
                receiverInputs: { endpoint: { host: '100.100.1.2', port: 2222 } },
            },
        });
        const context = {
            hostReviewedChild: createHostReviewedChildPortV1({ actionId: 'deployments.backups.configure', input, context: {} }),
        };

        const baseHost = {
            serverId: 'home',
            credentials: ownCredentials,
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'controller',
            artifacts: createCredentialedAccountArtifactStore(ownCredentials),
            readEnvironment: async () => readEnvironmentResult as never,
            resolveCreationDefaults: async () => ({ values: {}, sources: {} }),
            assertCurrent: async () => {},
            resolveRequestHeaders: async () => ({}),
        };

        // 1. With host.readMachine: 0 ApiClient.create (both source & receiver read via host.readMachine)
        const configureWithReader = createDeploymentBackupConfigureForHost({ ...baseHost, readMachine } as never);
        const resultWithReader = await configureWithReader(input, context);
        expect(resultWithReader).toMatchObject({ kind: 'setupIncomplete', errorCode: 'no_shared_private_network' });
        expect(readMachine).toHaveBeenCalledTimes(2);
        expect(createSpy, 'host.readMachine eliminates ApiClient.create in backupConfigureForHost').toHaveBeenCalledTimes(0);

        // 2. Direct caller without host.readMachine: falls back to ApiClient.create (2 calls for source + receiver)
        const configureWithoutReader = createDeploymentBackupConfigureForHost(baseHost as never);
        const resultWithoutReader = await configureWithoutReader(input, context);
        expect(resultWithoutReader).toMatchObject({ kind: 'setupIncomplete', errorCode: 'no_shared_private_network' });
        expect(createSpy).toHaveBeenCalledTimes(2);
    });
});
