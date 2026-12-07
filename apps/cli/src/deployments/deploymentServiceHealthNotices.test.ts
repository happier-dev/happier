import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { MachineServiceRowV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import type { ProjectManagedServiceHandle } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { attachDeploymentServiceHealthNotices, notifyDeploymentServiceHealthNoticesSettled } from '@/deployments/deploymentServiceHealthNotices';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

type EnvironmentHandle = Extract<ProjectManagedServiceHandle, { kind: 'environment' }>;
type ServiceHealthStatus = NonNullable<MachineServiceRowV1['health']>['status'];
type RowChangeListener = (change: Readonly<{ handle: EnvironmentHandle; row: MachineServiceRowV1 | null }>) => void;

function createServiceHarness(params: Readonly<{
    environmentId: string;
    machineId: string;
    serverId: string;
    serviceNames: readonly string[];
}>) {
    const rows = new Map<EnvironmentHandle, MachineServiceRowV1>();
    const listeners = new Map<EnvironmentHandle, Set<RowChangeListener>>();
    const handles: EnvironmentHandle[] = params.serviceNames.map(composeService => {
        const retirement = new AbortController();
        const environmentInstanceId = `env-inst-${params.environmentId}`;
        const serviceId = `${environmentInstanceId}/${composeService}`;
        const identity = {
            kind: 'deployment' as const,
            machineId: params.machineId,
            environmentId: params.environmentId,
            environmentInstanceId,
            serviceId,
            composeService,
        };
        const handle = {
            kind: 'environment',
            serverId: params.serverId,
            serviceId,
            deploymentId: 'deployment-a',
            instanceId: `gen-${composeService}`,
            identity,
            retirementSignal: retirement.signal,
            isCurrent: () => !retirement.signal.aborted,
            release: { installationId: 'installation-a' },
        } as unknown as EnvironmentHandle;
        rows.set(handle, {
            serviceId,
            name: composeService,
            authority: 'machine',
            state: 'running',
            generation: `gen-${composeService}`,
            capabilities: { restart: true, stop: true, start: true, logs: false },
            deployment: { deploymentId: 'deployment-a', installationId: 'installation-a', service: identity },
            health: { status: 'up' },
            native: { phase: 'running', readiness: 'ready' },
        } as unknown as MachineServiceRowV1);
        return handle;
    });

    const serviceRows = {
        read(handle: EnvironmentHandle) {
            const row = rows.get(handle);
            if (!row) throw new Error(`Missing service row for ${handle.serviceId}`);
            return row;
        },
        subscribe(_machineId: string, subscribedHandles: readonly EnvironmentHandle[], listener: RowChangeListener) {
            for (const handle of subscribedHandles) {
                let set = listeners.get(handle);
                if (!set) {
                    set = new Set();
                    listeners.set(handle, set);
                }
                set.add(listener);
            }
            return {
                dispose() {
                    for (const handle of subscribedHandles) listeners.get(handle)?.delete(listener);
                },
            };
        },
    };

    const setHealth = (handle: EnvironmentHandle, status: ServiceHealthStatus) => {
        const current = rows.get(handle)!;
        const next: MachineServiceRowV1 = {
            ...current,
            health: { status },
            native: {
                phase: status === 'up' ? 'running' : 'running',
                readiness: status === 'up' ? 'ready' : 'not_ready',
            },
        } as unknown as MachineServiceRowV1;
        rows.set(handle, next);
        for (const listener of listeners.get(handle) ?? []) {
            listener({ handle, row: next });
        }
    };

    return { handles, serviceRows, setHealth };
}

function createHttpHarness(accountId: string) {
    const stored = new Map<string, { id: string } & Record<string, unknown>>();
    const counts = {
        artifactListGets: 0,
        artifactIdGets: 0,
        artifact404Gets: 0,
        artifactWrites: 0,
        machineLabelReads: 0,
    };
    const namedMachine = (id: string, displayName: string) => ({
        id,
        managedMachineRef: null,
        active: true,
        revokedAt: null,
        replacedByMachineId: null,
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 0,
        metadata: createMachineContentCodec({ encryptionMode: 'plain' }).encodeStored({
            host: 'prod-host',
            displayName,
            platform: 'linux',
            happyCliVersion: 'test',
            homeDir: '/home/production',
            happyHomeDir: '/home/production/.happier',
        }),
    });

    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        const path = new URL(url).pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        }
        if (path === '/v1/machines/machine-a') {
            counts.machineLabelReads += 1;
            return { status: 200, data: { machine: namedMachine('machine-a', 'Production server') } };
        }
        if (path === '/v1/machines') {
            counts.machineLabelReads += 1;
            return { status: 200, data: [namedMachine('machine-a', 'Production server')] };
        }
        if (path === '/v1/artifacts') {
            counts.artifactListGets += 1;
            return { status: 200, data: artifactListResponse(url, [...stored.values()]) };
        }
        if (path.startsWith('/v1/artifacts/')) {
            counts.artifactIdGets += 1;
            const row = stored.get(path.split('/')[3]!);
            if (!row) {
                counts.artifact404Gets += 1;
                return { status: 404, data: { error: 'not_found' } };
            }
            return { status: 200, data: row };
        }
        return { status: 404, data: {} };
    });

    const post = vi.spyOn(axios, 'post').mockImplementation(async (url: string, input: unknown) => {
        const path = new URL(url).pathname;
        if (path === '/v1/machines/read-batch') {
            counts.machineLabelReads += 1;
            const { machineIds } = MachineReadBatchRequestV1Schema.parse(input);
            return {
                status: 200,
                data: MachineReadBatchResponseV1Schema.parse({
                    results: machineIds.map(machineId => ({
                        machineId,
                        status: 'found',
                        machine: namedMachine(machineId, 'Production server'),
                    })),
                }),
            };
        }
        if (path === '/v1/artifacts/read') return artifactReadResponse(input, id => stored.get(id) ?? null);
        const mutation = readCarrierMutation(input);
        const id = typeof mutation.id === 'string' ? mutation.id : path.split('/')[3]!;
        const prior = stored.get(id);
        const version = Number(prior?.headerVersion ?? 0) + 1;
        stored.set(id, {
            ...prior,
            ...mutation,
            id,
            ownerAccountId: accountId,
            access: 'owner',
            publicAudience: 'none',
            encryptionMode: 'plain',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: version,
            bodyVersion: version,
            seq: version,
            createdAt: 1,
            updatedAt: version,
        });
        counts.artifactWrites += 1;
        return { status: 200, data: { id, success: true, headerVersion: version, bodyVersion: version } };
    });

    const readStoredHeaders = () => [...stored.values()].map(row => decodePlainArtifactStoredContent(String(row.header)));
    return { stored, counts, readStoredHeaders, restore: () => { get.mockRestore(); post.mockRestore(); } };
}

afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

describe('attachDeploymentServiceHealthNotices boot and transition contracts', () => {
    const accountId = 'account-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const serverHttpBaseUrl = 'http://health-boot-contract.test';

    it('issues zero writeNotice, 404 GET, machine-label, and alert-source calls when attaching 25 healthy services with no open alert', async () => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        const serviceNames = Array.from({ length: 25 }, (_, i) => `svc-${i + 1}`);
        const harness = createServiceHarness({
            environmentId: environment.environment.id,
            machineId: 'machine-a',
            serverId: environment.environment.serverId,
            serviceNames,
        });
        const readHealthAlertSource = vi.fn(async () => ({ kind: 'unconfigured' as const }));
        const attachment = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: environment.environment.serverId,
            homeServerIdentityId: environment.environment.serverId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment,
            handles: harness.handles,
            serviceRows: harness.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => environment,
            readHealthAlertSource,
        });

        try {
            await attachment.settled();
            expect(http.counts.artifact404Gets, 'healthy boot must not trigger per-service 404 artifact GETs').toBe(0);
            expect(http.counts.artifactIdGets, 'healthy boot must not read individual artifacts when no open alert exists').toBe(0);
            expect(http.counts.artifactWrites, 'healthy boot must not write notices').toBe(0);
            expect(http.counts.machineLabelReads, 'healthy boot must not read machine labels').toBe(0);
            expect(readHealthAlertSource, 'healthy boot must not read alert delivery config').not.toHaveBeenCalled();
            expect(http.counts.artifactListGets, 'at most one open-notice list check on boot').toBeLessThanOrEqual(1);
            expect(http.stored.size).toBe(0);
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it('coalesces the initial open-notice check across concurrent multi-environment healthy boots', async () => {
        const http = createHttpHarness(accountId);
        const env1 = createDeploymentEnvironmentDetailV1();
        const env2 = createDeploymentEnvironmentDetailV1();
        const harness1 = createServiceHarness({
            environmentId: env1.environment.id,
            machineId: 'machine-a',
            serverId: env1.environment.serverId,
            serviceNames: Array.from({ length: 12 }, (_, i) => `a-svc-${i + 1}`),
        });
        const harness2 = createServiceHarness({
            environmentId: env2.environment.id,
            machineId: 'machine-a',
            serverId: env2.environment.serverId,
            serviceNames: Array.from({ length: 13 }, (_, i) => `b-svc-${i + 1}`),
        });
        const readHealthAlertSource = vi.fn(async () => ({ kind: 'unconfigured' as const }));
        const a1 = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: env1.environment.serverId,
            homeServerIdentityId: env1.environment.serverId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment: env1,
            handles: harness1.handles,
            serviceRows: harness1.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => env1,
            readHealthAlertSource,
        });
        const a2 = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: env2.environment.serverId,
            homeServerIdentityId: env2.environment.serverId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment: env2,
            handles: harness2.handles,
            serviceRows: harness2.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => env2,
            readHealthAlertSource,
        });

        try {
            await Promise.all([a1.settled(), a2.settled()]);
            expect(http.counts.artifact404Gets).toBe(0);
            expect(http.counts.artifactWrites).toBe(0);
            expect(http.counts.machineLabelReads).toBe(0);
            expect(readHealthAlertSource).not.toHaveBeenCalled();
            expect(http.counts.artifactListGets, 'concurrent environment boots share one open-notice scan').toBe(1);
        } finally {
            a1.dispose();
            a2.dispose();
            http.restore();
        }
    });

    it('still writes open and recovered notices on up -> down -> up transitions and ignores repeated healthy updates', async () => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        const harness = createServiceHarness({
            environmentId: environment.environment.id,
            machineId: 'machine-a',
            serverId: environment.environment.serverId,
            serviceNames: ['app', 'worker'],
        });
        const attachment = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: environment.environment.serverId,
            homeServerIdentityId: environment.environment.serverId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment,
            handles: harness.handles,
            serviceRows: harness.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => environment,
            readHealthAlertSource: async () => ({ kind: 'unconfigured' as const }),
        });

        try {
            await attachment.settled();
            expect(http.counts.artifactWrites).toBe(0);
            expect(http.counts.machineLabelReads).toBe(0);

            // Repeated healthy heartbeat without any outage does nothing.
            harness.setHealth(harness.handles[0]!, 'up');
            await attachment.settled();
            expect(http.counts.artifactWrites).toBe(0);
            expect(http.counts.machineLabelReads).toBe(0);

            // Transition up -> down opens the alert.
            harness.setHealth(harness.handles[0]!, 'down');
            await attachment.settled();
            expect(http.stored.size).toBe(1);
            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'open',
                resolved: false,
                title: 'app needs attention',
            });

            // Transition down -> up recovers the alert.
            harness.setHealth(harness.handles[0]!, 'up');
            await attachment.settled();
            expect(http.stored.size).toBe(1);
            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'recovered',
                resolved: false,
                title: 'app recovered',
            });

            const writesAfterRecovery = http.counts.artifactWrites;
            const labelsAfterRecovery = http.counts.machineLabelReads;
            harness.setHealth(harness.handles[0]!, 'up');
            await attachment.settled();
            expect(http.counts.artifactWrites).toBe(writesAfterRecovery);
            expect(http.counts.machineLabelReads).toBe(labelsAfterRecovery);
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it('recovers an existing open alert on daemon reattach without touching other healthy services', async () => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        const serviceNames = Array.from({ length: 10 }, (_, i) => `svc-${i + 1}`);
        const harness = createServiceHarness({
            environmentId: environment.environment.id,
            machineId: 'machine-a',
            serverId: environment.environment.serverId,
            serviceNames,
        });
        const attach = () => attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: environment.environment.serverId,
            homeServerIdentityId: environment.environment.serverId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment,
            handles: harness.handles,
            serviceRows: harness.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => environment,
            readHealthAlertSource: async () => ({ kind: 'unconfigured' as const }),
        });

        let attachment = attach();
        try {
            await attachment.settled();
            // Open an alert for svc-1 only.
            harness.setHealth(harness.handles[0]!, 'down');
            await attachment.settled();
            expect(http.readStoredHeaders()[0]).toMatchObject({ healthPhase: 'open', title: 'svc-1 needs attention' });

            // Simulate daemon crash/restart while svc-1 recovers.
            attachment.dispose();
            harness.setHealth(harness.handles[0]!, 'up');
            http.counts.artifact404Gets = 0;
            http.counts.machineLabelReads = 0;
            http.counts.artifactWrites = 0;

            attachment = attach();
            await attachment.settled();

            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'recovered',
                resolved: false,
                title: 'svc-1 recovered',
            });
            expect(http.counts.artifactWrites, 'only the 1 open alert is updated to recovered').toBe(1);
            expect(http.counts.machineLabelReads, 'only the 1 open alert reads machine labels').toBe(1);
            expect(http.counts.artifact404Gets, 'the other 9 healthy services issue 0 404 GETs').toBe(0);
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it('admits a joining first-deploy observer upon settlement and writes open/recovered notices on up -> down (stopped) -> up without a saved alert rule', async () => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        const targetLink = environment.targetLinks[0]!.targetLink;
        const member = targetLink.members[0]!;
        // First deploy: member starts as joining and activeDeploymentId is not yet set during executeMember.
        member.state = 'joining';
        delete targetLink.activeDeploymentId;

        const harness = createServiceHarness({
            environmentId: environment.environment.id,
            machineId: 'machine-a',
            serverId: environment.environment.serverId,
            serviceNames: ['worker'],
        });
        const attachment = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: environment.environment.serverId,
            homeServerIdentityId: environment.environment.serverId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment,
            handles: harness.handles,
            serviceRows: harness.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => structuredClone(environment),
            readHealthAlertSource: async () => ({ kind: 'unconfigured' as const }),
        });

        try {
            await attachment.settled();
            expect(http.stored.size, 'joining member must not write notices before settlement').toBe(0);

            // Rollout settles: member becomes active and activeDeploymentId points to this generation.
            member.state = 'active';
            targetLink.activeDeploymentId = harness.handles[0]!.deploymentId;
            notifyDeploymentServiceHealthNoticesSettled({
                environmentId: environment.environment.id,
                deploymentId: harness.handles[0]!.deploymentId,
            });
            await attachment.settled();

            // Native Compose worker stops unexpectedly (up -> down, reason: stopped, no saved alert rule).
            harness.setHealth(harness.handles[0]!, 'down');
            await attachment.settled();

            expect(http.stored.size, 'first-deploy up -> down (stopped) must write Deployment-linked service_health notice').toBe(1);
            expect(http.readStoredHeaders()[0]).toMatchObject({
                source: {
                    kind: 'host',
                    topic: 'service_health',
                    subject: {
                        kind: 'deployment',
                        machineId: 'machine-a',
                        environmentId: environment.environment.id,
                        composeService: 'worker',
                    },
                },
                page: {
                    kind: 'host',
                    page: 'machine_service',
                    environment: {
                        environmentId: environment.environment.id,
                        projectSourceId: environment.environment.projectSourceId,
                    },
                },
                healthPhase: 'open',
                resolved: false,
                title: 'worker needs attention',
            });

            // Restart recovers the notice.
            harness.setHealth(harness.handles[0]!, 'up');
            await attachment.settled();
            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'recovered',
                resolved: false,
                title: 'worker recovered',
            });
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it('admits notices when input.serverId is a local profile ID and Home returns homeServerIdentityId', async () => {
        const http = createHttpHarness(accountId);
        const homeServerIdentityId = 'srv_portable_home';
        const environment = createDeploymentEnvironmentDetailV1();
        environment.environment.serverId = homeServerIdentityId;
        const harness = createServiceHarness({
            environmentId: environment.environment.id,
            machineId: 'machine-a',
            serverId: homeServerIdentityId,
            serviceNames: ['worker'],
        });
        const attachment = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: 'default',
            homeServerIdentityId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment,
            handles: harness.handles,
            serviceRows: harness.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => structuredClone(environment),
            readHealthAlertSource: async () => ({ kind: 'unconfigured' as const }),
        });

        try {
            await attachment.settled();
            harness.setHealth(harness.handles[0]!, 'down');
            await attachment.settled();

            expect(http.stored.size, 'profile serverId must not silently drop admission against homeServerIdentityId').toBe(1);
            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'open',
                title: 'worker needs attention',
            });
        } finally {
            attachment.dispose();
            http.restore();
        }
    });
});
