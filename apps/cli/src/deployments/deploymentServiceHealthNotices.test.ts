import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import { logger } from '@/ui/logger';
import { createDeploymentHealthAggregateLeaseV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import type { ChangeEntry } from '@happier-dev/protocol/changes';
import { isRecord } from '@happier-dev/protocol/common/records';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { MachineReadBatchRequestV1Schema, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readDeploymentNoticeMachineLabels, readDeploymentNoticeSubject } from '@/deployments/deploymentNoticeLabels';
import type { MachineServiceRowV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import { createManagedServicesOwner, type ProjectManagedServiceHandle } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { attachDeploymentServiceHealthNotices, attachInfrastructureServiceHealthNotices } from '@/deployments/deploymentServiceHealthNotices';
import { readArtifactMutationKind, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { InfrastructureServiceDeclaration } from '@/plugins/runtime/invocation/services/infrastructureManagedServices';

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
            machineId: params.machineId,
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

    const setHealth = (handle: EnvironmentHandle, status: ServiceHealthStatus, reason?: string) => {
        const current = rows.get(handle)!;
        const next: MachineServiceRowV1 = {
            ...current,
            health: { status, observedAtMs: Date.now(), ...(reason ? { reason } : {}) },
            native: {
                phase: reason === 'stopped' ? 'stopped' : 'running',
                readiness: status === 'up' ? 'ready' : reason ? 'not_reported' : 'not_ready',
            },
        } as unknown as MachineServiceRowV1;
        rows.set(handle, next);
        for (const listener of listeners.get(handle) ?? []) {
            listener({ handle, row: next });
        }
    };

    return { handles, serviceRows, setHealth };
}

function createHttpHarness(accountId: string, readChanges?: (after: number) => readonly ChangeEntry[],
    machineNames?: ReadonlyMap<string, string>) {
    const stored = new Map<string, { id: string } & Record<string, unknown>>();
    const counts = {
        artifactListGets: 0,
        artifactReadBatchPosts: 0,
        artifactIdGets: 0,
        artifact404Gets: 0,
        artifactWrites: 0,
        machineLabelReads: 0,
        machineListAllGets: 0,
        machineSingleGets: 0,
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
        const { pathname: path, searchParams } = new URL(url);
        if (path === '/v2/changes' && readChanges) {
            const after = Number(searchParams.get('after'));
            const changes = readChanges(after);
            return { status: 200, data: { changes, nextCursor: changes.at(-1)?.cursor ?? after } };
        }
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
        }
        if (path === '/v1/machines/machine-a') {
            counts.machineLabelReads += 1;
            counts.machineSingleGets += 1;
            return { status: 200, data: { machine: namedMachine('machine-a', 'Production server') } };
        }
        if (path === '/v1/machines') {
            counts.machineLabelReads += 1;
            counts.machineListAllGets += 1;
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

    const project = { name: 'Field Guide' };
    const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
        const sourceId = /^\/v1\/projects\/sources\/([^/]+)$/u.exec(new URL(String(config.url)).pathname)?.[1];
        if (!sourceId) return { status: 404, data: {} };
        return { status: 200, data: { ok: true, canManage: true, source: { id: sourceId, revision: 1, name: project.name,
            owner: { kind: 'account', accountId }, audience: [], createdByAccountId: accountId } } };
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
                        machine: namedMachine(machineId, machineNames?.get(machineId) ?? 'Production server'),
                    })),
                }),
            };
        }
        if (path === '/v1/artifacts/read') {
            counts.artifactReadBatchPosts += 1;
            return artifactReadResponse(input, id => stored.get(id) ?? null);
        }
        const mutation = readCarrierMutation(input);
        const id = typeof mutation.id === 'string' ? mutation.id : path.split('/')[3]!;
        const prior = stored.get(id);
        const version = Number(prior?.headerVersion ?? 0) + 1;
        const kind = readArtifactMutationKind(input, mutation);
        stored.set(id, {
            id,
            header: mutation.header ?? prior?.header,
            body: mutation.body ?? prior?.body,
            kind: kind.kind ?? prior?.kind ?? null,
            kindHint: kind.kindHint ?? prior?.kindHint ?? null,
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

    const readStoredTexts = () => [...stored.values()].map(row => JSON.stringify(decodePlainArtifactStoredContent(String(row.body))));
    const readStoredHeaders = () => [...stored.values()].map(row => {
        const header = decodePlainArtifactStoredContent(String(row.header));
        if (!isRecord(header)) throw new Error('Expected a plain notice header');
        return header;
    });
    return { stored, counts, project, readStoredHeaders, readStoredTexts, restore: () => { get.mockRestore(); post.mockRestore(); request.mockRestore(); } };
}

afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

describe('attachDeploymentServiceHealthNotices boot and transition contracts', () => {
    const accountId = 'account-owner';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const serverHttpBaseUrl = 'http://health-boot-contract.test';

    it('retains the exact infrastructure notice when a stopped native process recovers', async () => {
        const http = createHttpHarness(accountId);
        const channel = await createRequesterCurrentnessSocketHarness();
        const account = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: serverHttpBaseUrl });
        const owner = createManagedServicesOwner({ processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope });
        const target = { serverId: 'home', machineId: 'machine-a' };
        const lifetime = new AbortController();
        const running = { phase: 'running' as const, readiness: 'not_reported' as const, endpoint: null };
        let push: Parameters<InfrastructureServiceDeclaration['lifecycle']['observe']>[0] | undefined;
        const declaration: InfrastructureServiceDeclaration = {
            identity: { kind: 'infrastructure', machineId: target.machineId, serviceId: 'caddy', declarationRevision: 'installed-recipe-1' },
            name: 'Caddy', signal: lifetime.signal,
            lifecycle: { async inspect() { return running; }, async observe(listener) {
                push = listener;
                return { async dispose() { push = undefined; } };
            } },
        };
        const attachment = attachInfrastructureServiceHealthNotices({ owner, target, signal: lifetime.signal,
            readInstalledRuntime: async () => ({ accountId, credentials: { token, encryption: null }, serverHttpBaseUrl, isCurrent: async () => true }) });
        try {
            await account.read();
            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'caddy-recipe' }, [declaration]);
            push?.({ phase: 'stopped', readiness: 'not_ready', endpoint: null });
            await vi.waitFor(() => expect(http.readStoredHeaders()).toEqual([expect.objectContaining({
                source: { kind: 'host', topic: 'service_health', subject: declaration.identity },
                page: { kind: 'host', page: 'machine_service', machine: target, service: declaration.identity },
                type: 'update', healthPhase: 'open', resolved: false,
            })]));
            const [id] = http.stored.keys();
            push?.(running);
            await vi.waitFor(() => expect(http.readStoredHeaders()).toEqual([expect.objectContaining({ healthPhase: 'recovered' })]));
            expect([...http.stored.keys()]).toEqual([id]);
            const [handle] = owner.listInfrastructureServices();
            expect(owner.machineServiceRows.read(handle)).toMatchObject({ native: { phase: 'running', readiness: 'not_reported' } });
        } finally {
            lifetime.abort();
            attachment.dispose();
            await owner.dispose();
            await account.dispose();
            await channel.close();
            http.restore();
        }
    });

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

    it('batches initial healthy-boot notice reads once per Environment', async () => {
        const http = createHttpHarness(accountId);
        const env1 = createDeploymentEnvironmentDetailV1();
        const env2 = createDeploymentEnvironmentDetailV1();
        env2.environment.id = 'environment-b';
        env2.targetLinks[0]!.targetLink.environmentId = env2.environment.id;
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
            expect(http.counts.artifactListGets, 'concurrent environment boots must not page all account notices').toBe(0);
            expect(http.counts.artifactReadBatchPosts, 'each Environment batches its service notice keys once').toBe(2);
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
                title: `Field Guide ${environment.content!.name}: app needs attention`,
            });
            expect(http.readStoredTexts()[0]).toContain('app runs on Production server, but its health check fails.');

            // Transition down -> up recovers the alert.
            harness.setHealth(harness.handles[0]!, 'up');
            await attachment.settled();
            expect(http.stored.size).toBe(1);
            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'recovered',
                resolved: false,
                title: `Field Guide ${environment.content!.name}: app recovered`,
            });
            expect(http.readStoredTexts()[0]).toContain('app runs again on Production server.');

            harness.setHealth(harness.handles[1]!, 'down', 'stopped');
            await attachment.settled();
            expect(http.readStoredHeaders()[1]).toMatchObject({ title: `Field Guide ${environment.content!.name}: worker stopped` });
            expect(http.readStoredTexts()[1]).toContain('worker stopped on Production server.');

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

    it.each(['up', 'unknown'] as const)('recovers an existing open alert on reattach when the first reading is %s, without touching other healthy services', async (firstReading) => {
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
            expect(http.readStoredHeaders()[0]).toMatchObject({ healthPhase: 'open', title: `Field Guide ${environment.content!.name}: svc-1 needs attention` });

            // Simulate daemon crash/restart while svc-1 recovers.
            attachment.dispose();
            harness.setHealth(harness.handles[0]!, firstReading);
            http.counts.artifact404Gets = 0;
            http.counts.machineLabelReads = 0;
            http.counts.artifactWrites = 0;

            attachment = attach();
            await attachment.settled();
            // A restored or restarted service starts unread and answers a moment later.
            if (firstReading === 'unknown') {
                expect(http.readStoredHeaders()[0]).toMatchObject({ healthPhase: 'open' });
                harness.setHealth(harness.handles[0]!, 'up');
                await attachment.settled();
            }

            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'recovered',
                resolved: false,
                title: `Field Guide ${environment.content!.name}: svc-1 recovered`,
            });
            expect(http.counts.artifactWrites, 'only the 1 open alert is updated to recovered').toBe(1);
            expect(http.counts.machineLabelReads, 'only the 1 open alert reads machine labels').toBe(1);
            expect(http.counts.artifact404Gets, 'the other 9 healthy services issue 0 404 GETs').toBe(0);
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it.each([
        { down: 'stopped', closes: true, services: ['db'], names: 'db', restarts: ['Restart service'] },
        { down: undefined, closes: false, services: ['db'], names: 'db', restarts: ['Restart service'] },
        { down: 'stopped', closes: true, services: ['db', 'page'], names: 'db, page', restarts: ['Restart db', 'Restart page'] },
    ] as const)('writes one Environment alert that names a stopped service and closes it when the service runs again only after a stop ($down, $names)', async ({ down, closes, services, names, restarts }) => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        const targetLink = environment.targetLinks[0]!.targetLink;
        const member = targetLink.members[0]!;
        const harness = createServiceHarness({ environmentId: environment.environment.id, machineId: member.machineId,
            serverId: environment.environment.serverId, serviceNames: services });
        const database = (status: 'down' | 'unknown', reason?: string, observedAtMs = 1, downServices: readonly string[] = services) => ({ environment: environment.environment, targetLink,
            observations: [{ environmentId: environment.environment.id, targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision,
                machineId: member.machineId, installationId: member.installationId, role: 'runtime' as const, observedAtMs,
                source: { kind: 'native' as const }, services: downServices.map(serviceId => ({ serviceId, observation: { status, observedAtMs, ...(reason ? { reason } : {}) } })) }] });
        const lifetime = new AbortController();
        const health = createDeploymentHealthAggregateLeaseV1({ initial: database('unknown', 'running_unverified'),
            isCurrent: () => !lifetime.signal.aborted, retirementSignal: lifetime.signal });
        const attachment = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null }, serverId: environment.environment.serverId,
            homeServerIdentityId: environment.environment.serverId, serverHttpBaseUrl, machineId: member.machineId, environment,
            handles: harness.handles, health,
            serviceRows: harness.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => environment,
            readHealthAlertSource: async () => ({ kind: 'unconfigured' as const }),
        });
        const phases = () => http.readStoredHeaders().map(header => header.healthPhase);
        try {
            await attachment.settled();
            for (const handle of harness.handles) harness.setHealth(handle, 'down', down);
            health.adopt(database('down', down, 2));
            await attachment.settled();
            expect(phases()).toEqual(['open']);
            expect(http.readStoredHeaders()[0]).toMatchObject({ title: `Field Guide ${environment.content!.name}: ${names} ${down === 'stopped' ? 'stopped' : 'needs attention'}`,
                recoveryChoices: restarts.map(label => ({ actionId: 'deployments.restart', label })) });
            expect(http.readStoredTexts()[0]).toContain(down === 'stopped' ? 'db stopped on Production server.'
                : 'db runs on Production server, but its health check fails.');

            if (services.length > 1) {
                const [noticeId] = http.stored.keys();
                const openedWrites = http.counts.artifactWrites;
                harness.setHealth(harness.handles[1]!, 'up');
                health.adopt(database('down', down, 3, ['db']));
                await attachment.settled();
                expect(http.readStoredHeaders()[0]).toMatchObject({
                    title: `Field Guide ${environment.content!.name}: db stopped`,
                    healthPhase: 'open',
                });
                expect([...http.stored.keys()]).toEqual([noticeId]);
                expect(http.counts.artifactWrites).toBe(openedWrites + 1);
                health.adopt(database('down', down, 4, ['db']));
                await attachment.settled();
                expect(http.counts.artifactWrites).toBe(openedWrites + 1);

                harness.setHealth(harness.handles[0]!, 'unknown', 'running_unverified');
                harness.setHealth(harness.handles[1]!, 'down', down);
                health.adopt(database('down', down, 5, ['page']));
                await attachment.settled();
                expect(health.snapshot().status).toBe('down');
                expect(http.readStoredHeaders()[0]).toMatchObject({
                    title: `Field Guide ${environment.content!.name}: page stopped`,
                    recoveryChoices: [{ actionId: 'deployments.restart', input: { service: { composeService: 'page' } } }],
                });
            }

            for (const handle of harness.handles) harness.setHealth(handle, 'unknown', 'running_unverified');
            health.adopt(database('unknown', 'running_unverified', 6));
            await attachment.settled();
            expect(phases()).toEqual([closes ? 'recovered' : 'open']);
        } finally {
            lifetime.abort();
            attachment.dispose();
            health.dispose();
            http.restore();
        }
    });

    it.each([
        { down: 'stopped', closes: true },
        { down: undefined, closes: false },
    ] as const)('closes an alert an earlier start left open when the service without a health check already runs again, only after a stop ($down)', async ({ down, closes }) => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        const targetLink = environment.targetLinks[0]!.targetLink;
        const member = targetLink.members[0]!;
        const database = (status: 'down' | 'unknown', reason?: string) => ({ environment: environment.environment, targetLink,
            observations: [{ environmentId: environment.environment.id, targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision,
                machineId: member.machineId, installationId: member.installationId, role: 'runtime' as const, observedAtMs: 1,
                source: { kind: 'native' as const }, services: [{ serviceId: 'db', observation: { status, observedAtMs: 1, ...(reason ? { reason } : {}) } }] }] });
        const start = async (initial: ReturnType<typeof database>) => {
            const lifetime = new AbortController();
            const health = createDeploymentHealthAggregateLeaseV1({ initial, isCurrent: () => !lifetime.signal.aborted, retirementSignal: lifetime.signal });
            const attachment = attachDeploymentServiceHealthNotices({
                credentials: { token, encryption: null }, serverId: environment.environment.serverId,
                homeServerIdentityId: environment.environment.serverId, serverHttpBaseUrl, machineId: member.machineId, environment,
                handles: [], health, readEnvironment: async () => environment,
                readHealthAlertSource: async () => ({ kind: 'unconfigured' as const }),
            });
            await attachment.settled();
            lifetime.abort();
            attachment.dispose();
            health.dispose();
        };
        const phases = () => http.readStoredHeaders().map(header => header.healthPhase);
        try {
            await start(database('down', down));
            expect(phases()).toEqual(['open']);
            await start(database('unknown', 'running_unverified'));
            expect(phases()).toEqual([closes ? 'recovered' : 'open']);
            if (closes) {
                const text = JSON.stringify([...http.stored.values()].map(row => decodePlainArtifactStoredContent(String(row.body))));
                expect(text).toContain('Running again on ');
                expect(text).not.toContain('(running_unverified)');
            }
        } finally { http.restore(); }
    });

    it('names the unreachable edge and recovers the same Environment notice', async () => {
        const edgeMachineId = 'edge-machine';
        const http = createHttpHarness(accountId, undefined, new Map([[edgeMachineId, 'Gateway West']]));
        const environment = createDeploymentEnvironmentDetailV1();
        const targetLink = environment.targetLinks[0]!.targetLink;
        const member = targetLink.members[0]!;
        environment.environment.ingress = { kind: 'edgeCaddy', edgeMachineId };
        const target = { environmentId: environment.environment.id, targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision };
        const observations = (edge: 'up' | 'down', observedAtMs: number) => [
            { ...target, machineId: member.machineId, installationId: member.installationId, observedAtMs,
                role: 'runtime' as const, status: 'up' as const, source: { kind: 'native' as const } },
            { ...target, machineId: edgeMachineId, observedAtMs,
                role: 'edge' as const, status: edge, source: { kind: 'domain' as const, observerMachineId: member.machineId } },
        ];
        const lifetime = new AbortController();
        const health = createDeploymentHealthAggregateLeaseV1({
            initial: { environment: environment.environment, targetLink, observations: observations('up', 1) },
            isCurrent: () => !lifetime.signal.aborted, retirementSignal: lifetime.signal,
        });
        const attachment = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null }, serverId: environment.environment.serverId,
            homeServerIdentityId: environment.environment.serverId, serverHttpBaseUrl, machineId: member.machineId,
            environment, handles: [], health, readEnvironment: async () => environment,
        });

        try {
            await attachment.settled();
            health.adopt({ environment: environment.environment, targetLink, observations: observations('down', 2) });
            await attachment.settled();
            expect(http.readStoredHeaders()).toEqual([expect.objectContaining({
                healthPhase: 'open', title: `Field Guide ${environment.content!.name}: 1 of 2 servers down — Edge Gateway West down: app unreachable`,
            })]);
            const [opened] = http.stored.keys();
            health.adopt({ environment: environment.environment, targetLink, observations: observations('up', 3) });
            await attachment.settled();
            expect(http.readStoredHeaders()).toEqual([expect.objectContaining({ healthPhase: 'recovered' })]);
            expect([...http.stored.keys()]).toEqual([opened]);
        } finally {
            lifetime.abort();
            attachment.dispose();
            health.dispose();
            http.restore();
        }
    });

    it('admits a first-deploy local-profile observer from the Home settlement feed', async () => {
        let changes: ChangeEntry[] = [];
        const readChanges = vi.fn((after: number) => changes.filter(change => change.cursor > after));
        const http = createHttpHarness(accountId, readChanges);
        const channel = await createRequesterCurrentnessSocketHarness();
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
            serverId: 'local-profile-id',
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
            await vi.waitFor(() => expect(readChanges).toHaveBeenCalled());
            await attachment.settled();
            expect(http.stored.size, 'joining member must not write notices before settlement').toBe(0);

            // Rollout settles: member becomes active and activeDeploymentId points to this generation.
            member.state = 'active';
            targetLink.activeDeploymentId = harness.handles[0]!.deploymentId;
            changes = [
                { ...buildDeploymentAccountChangeV1({ environmentId: 'another-environment', revision: 1 }), cursor: 1, changedAt: 1 },
                { ...buildDeploymentAccountChangeV1({ environmentId: environment.environment.id, revision: 2 }), cursor: 2, changedAt: 2 },
            ];
            await channel.hintAccountChange(2);
            await vi.waitFor(async () => {
                await attachment.settled();
                expect(http.counts.artifactReadBatchPosts).toBe(1);
            });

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
                title: `Field Guide ${environment.content!.name}: worker needs attention`,
            });

            // Restart recovers the notice.
            harness.setHealth(harness.handles[0]!, 'up');
            await attachment.settled();
            expect(http.readStoredHeaders()[0]).toMatchObject({
                healthPhase: 'recovered',
                resolved: false,
                title: `Field Guide ${environment.content!.name}: worker recovered`,
            });
        } finally {
            attachment.dispose();
            await channel.close();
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
                title: `Field Guide ${environment.content!.name}: worker needs attention`,
            });
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it.each([true, false])('loads rollback history lazily and fills only the available restart slots (rollback: %s)', async hasRollback => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        environment.environment.controllerMachineId = 'machine-a';
        const targetLink = environment.targetLinks[0]!.targetLink;
        const member = { machineId: 'machine-a', installationId: 'installation-a' };
        targetLink.members = [{ ...member, state: 'active' }];
        targetLink.machines = ['machine-a'];

        const serviceNames = ['web', 'jobs', 'db', 'mail'];
        const makeReceipt = (index: number) => {
            const id = `release-${index}`;
            const receipt = createDeploymentReceiptDetailV1({
                deployment: {
                    ...createDeploymentReceiptHeaderV1({
                        id,
                        environmentId: environment.environment.id,
                        targetLinkId: targetLink.id,
                        state: 'succeeded',
                        requestedAtMs: 1000 - index,
                    }),
                    contentArtifactId: `artifact-${id}`,
                },
            });
            receipt.content.sourceIntent = { kind: 'stored', document: 'services: {app: {image: "example/app:latest"}}',
                contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`, profiles: [], services: ['app'] };
            if (hasRollback && index > 1) {
                receipt.content.images = receipt.content.images.map(image => ({ ...image, configDigest: `sha256:${'b'.repeat(64)}` }));
            }
            receipt.content.machineResults = [{
                ...member,
                steps: [],
                activation: 'succeeded',
                health: 'healthy',
                currentDeploymentId: id,
            }];
            receipt.content.ownServer = {
                approvedInputBasis: {
                    v: 1,
                    environmentId: environment.environment.id,
                    environmentRevision: environment.environment.revision,
                    targetLinkId: targetLink.id,
                    targetLinkRevision: targetLink.revision,
                    sourceIntent: receipt.content.sourceIntent,
                    manifestFingerprint: `manifest-${index}`,
                    configInputDigests: [],
                    physicalProjectName: 'test-compose',
                    toolVersion: '2.40.1',
                    services: serviceNames,
                    profiles: [],
                    members: [member],
                    bindings: [],
                    images: [],
                },
            };
            return receipt;
        };

        const allReceipts = Array.from({ length: 15 }, (_, index) => makeReceipt(index + 1));
        targetLink.activeDeploymentId = allReceipts[0]!.deployment.id;

        const harness = createServiceHarness({
            environmentId: environment.environment.id,
            machineId: 'machine-a',
            serverId: environment.environment.serverId,
            serviceNames,
        });
        for (const handle of harness.handles) (handle as { deploymentId: string }).deploymentId = allReceipts[0]!.deployment.id;

        let receiptsConsumedOnBoot = 0;
        let totalReceiptsConsumed = 0;
        let receiptStreamCalls = 0;
        const attachment = attachDeploymentServiceHealthNotices({
            credentials: { token, encryption: null },
            serverId: environment.environment.serverId,
            homeServerIdentityId: environment.environment.serverId,
            serverHttpBaseUrl,
            machineId: 'machine-a',
            environment,
            recoveryReceipt: allReceipts[0]!,
            handles: harness.handles,
            serviceRows: harness.serviceRows as unknown as Parameters<typeof attachDeploymentServiceHealthNotices>[0]['serviceRows'],
            readEnvironment: async () => environment,
            readHealthAlertSource: async () => ({ kind: 'unconfigured' as const }),
            nativeWorkload: {
                installationId: 'installation-a',
                handles: harness.handles as unknown as NonNullable<Parameters<typeof attachDeploymentServiceHealthNotices>[0]['nativeWorkload']>['handles'],
                rows: harness.serviceRows as unknown as NonNullable<Parameters<typeof attachDeploymentServiceHealthNotices>[0]['nativeWorkload']>['rows'],
                readReceipt: async () => { throw new Error('Unexpected receipt read'); },
                async *receipts() {
                    receiptStreamCalls += 1;
                    for (const receipt of allReceipts) {
                        totalReceiptsConsumed += 1;
                        yield receipt;
                    }
                },
            },
        });

        try {
            await attachment.settled();
            receiptsConsumedOnBoot = totalReceiptsConsumed;
            console.info('CLI_BOOT_RECEIPT_COUNTS', { receiptStreamCalls, receiptsConsumedOnBoot, totalAvailable: allReceipts.length });
            expect(receiptsConsumedOnBoot, 'healthy boot must stop at the 1st needed receipt instead of draining all 15').toBe(1);

            // Outage resumes the single admitted receipt stream without reopening native.receipts.
            for (const handle of harness.handles) harness.setHealth(handle, 'down');
            await attachment.settled();
            expect(receiptStreamCalls, 'outage reuses the single admitted receipt stream').toBe(1);
            expect(totalReceiptsConsumed, 'outage drains remaining receipts once without re-reading the first').toBe(allReceipts.length);
            expect(http.readStoredHeaders()).toEqual([expect.objectContaining({
                recoveryChoices: [
                    expect.objectContaining({ actionId: 'deployments.restart', label: 'Restart web',
                        input: expect.objectContaining({ service: expect.objectContaining({ composeService: 'web' }) }) }),
                    expect.objectContaining({ actionId: 'deployments.restart', label: 'Restart jobs',
                        input: expect.objectContaining({ service: expect.objectContaining({ composeService: 'jobs' }) }) }),
                    hasRollback
                        ? expect.objectContaining({ actionId: 'deployments.rollback', input: expect.objectContaining({ deploymentId: 'release-2' }) })
                        : expect.objectContaining({ actionId: 'deployments.restart', label: 'Restart db',
                            input: expect.objectContaining({ service: expect.objectContaining({ composeService: 'db' }) }) }),
                ],
            })]);
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it('queries only open service_health notices by key instead of paging unrelated account_notice.v1 artifacts on healthy boot', async () => {
        const http = createHttpHarness(accountId);
        // Seed 50 unrelated account_notice.v1 artifacts (all scanned & decoded under store.list).
        for (let index = 0; index < 50; index++) {
            const id = `unrelated-notice-${index}`;
            http.stored.set(id, {
                id,
                ownerAccountId: accountId,
                access: 'owner',
                publicAudience: 'none',
                encryptionMode: 'plain',
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                kind: 'v1:other:account_notice.v1',
                header: encodePlainArtifactStoredContent({
                    v: 1,
                    kind: 'account_notice.v1',
                    title: `Unrelated notice ${index}`,
                    type: 'update',
                    status: 'open',
                    resolved: false,
                    source: { kind: 'plugin', pluginId: 'happier.test', localId: `notice-${index}` },
                }),
                body: encodePlainArtifactStoredContent({}),
                headerVersion: 1,
                bodyVersion: 1,
                seq: 1,
                createdAt: 1,
                updatedAt: index + 1,
            });
        }
        const environment = createDeploymentEnvironmentDetailV1();
        const harness = createServiceHarness({
            environmentId: environment.environment.id,
            machineId: 'machine-a',
            serverId: environment.environment.serverId,
            serviceNames: ['svc-1', 'svc-2', 'svc-3', 'svc-4', 'svc-5'],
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
            console.info('CLI_HEALTHY_NOTICE_COUNTS', {
                artifactListGets: http.counts.artifactListGets,
                artifactReadBatchPosts: http.counts.artifactReadBatchPosts,
                artifact404Gets: http.counts.artifact404Gets,
            });
            expect(http.counts.artifactListGets, 'healthy boot must NOT page all account_notice.v1 artifacts').toBe(0);
            expect(http.counts.artifactReadBatchPosts, 'healthy boot queries only its service_health notice keys in one batch').toBe(1);
            expect(http.counts.artifact404Gets).toBe(0);
        } finally {
            attachment.dispose();
            http.restore();
        }
    });

    it('names the app and its Environment once, and still names the Environment when the app cannot be read', async () => {
        const http = createHttpHarness(accountId);
        const environment = createDeploymentEnvironmentDetailV1();
        const read = () => readDeploymentNoticeSubject({ credentials: { token },
            serverHttpBaseUrl }, environment, new AbortController().signal);
        try {
            expect(await read()).toBe(`Field Guide ${environment.content!.name}`);
            expect(await readDeploymentNoticeSubject({ credentials: { token }, serverHttpBaseUrl },
                { ...environment, content: null }, new AbortController().signal)).toBe('Field Guide');
            http.project.name = environment.content!.name.toUpperCase();
            expect(await read()).toBe(environment.content!.name);
            const warn = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
            vi.spyOn(axios, 'request').mockResolvedValueOnce({ status: 200, data: { ok: false, error: 'source_access_denied' } });
            expect(await read()).toBe(environment.content!.name);
            expect(JSON.stringify(warn.mock.calls)).toContain('source_access_denied');
            warn.mockRestore();
            vi.spyOn(axios, 'request').mockRejectedValue(new Error('Home unreachable'));
            expect(await read()).toBe(environment.content!.name);
        } finally {
            http.restore();
        }
    });

    it('reads only the requested machineId(s) for notice labels instead of listing all Account Machines', async () => {
        const http = createHttpHarness(accountId);
        try {
            const labels = await readDeploymentNoticeMachineLabels({
                credentials: { token, encryption: null },
                token,
                serverHttpBaseUrl,
                machineIds: ['machine-a'],
            });
            expect(labels.get('machine-a')).toBe('Production server');
            expect(http.counts.machineListAllGets, 'must never call GET /v1/machines whole-account list').toBe(0);
            expect(http.counts.machineSingleGets, 'must read only the requested machineId').toBe(1);

            const empty = await readDeploymentNoticeMachineLabels({
                credentials: { token, encryption: null },
                token,
                serverHttpBaseUrl,
                machineIds: [],
            });
            expect(empty.size).toBe(0);
            expect(http.counts.machineSingleGets).toBe(1);
            expect(http.counts.machineListAllGets).toBe(0);
        } finally {
            http.restore();
        }
    });
});
