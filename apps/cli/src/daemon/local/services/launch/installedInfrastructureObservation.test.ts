import { describe, expect, it, vi } from 'vitest';
import { MachineServiceRowV1Schema, type ActionExecutorContext } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { requesterActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineServicesRuntime } from './machineServices';
import { selectVisibleMachineProjectServices } from './machineServiceDisclosure';
import {
    observeInstalledInfrastructureDeclarationChanges,
    readInstalledCloudflaredService,
    readInstalledInfrastructureServices,
    readInstalledTailscaledService,
    type InstalledInfrastructureIo,
    type SystemdUnitMonitorEvent,
} from './installedInfrastructureObservation';
import type { DockerEngineEventSource } from './dockerEngineObservation';

const CONTAINER_ID = 'a'.repeat(64);
const TUNNEL_ID = '12345678-1234-4234-8234-123456789abc';
const TOKEN_PATH = `/etc/cloudflared/happier-${TUNNEL_ID}.token`;

function cloudflaredContainerRow(overrides: { running?: boolean; status?: string; foreign?: boolean; id?: string } = {}) {
    const running = overrides.running ?? true;
    const status = overrides.status ?? (running ? 'running' : 'exited');
    return {
        Id: overrides.id ?? CONTAINER_ID,
        Name: `/happier-cloudflared-${TUNNEL_ID}`,
        Config: {
            Image: 'docker.io/cloudflare/cloudflared:2025.4.0',
            User: '0:0',
            Entrypoint: ['cloudflared'],
            Cmd: ['tunnel', '--no-autoupdate', '--metrics', '127.0.0.1:20241', 'run', '--token=', '--token-file', TOKEN_PATH],
            Labels: overrides.foreign ? {} : { 'dev.happier.machine-setup.recipe': 'cloudflare-connector@1' },
        },
        HostConfig: {
            RestartPolicy: { Name: 'unless-stopped' },
            NetworkMode: 'happier-private',
            Privileged: false,
            ReadonlyRootfs: true,
            PublishAllPorts: false,
            PortBindings: {},
            Binds: null,
            CapAdd: null,
            CapDrop: ['ALL'],
            SecurityOpt: ['no-new-privileges'],
            Mounts: [{ Type: 'bind', Source: TOKEN_PATH, Target: TOKEN_PATH, ReadOnly: true }],
        },
        NetworkSettings: { Networks: { 'happier-private': {} } },
        State: { Running: running, Status: status, RestartCount: 0 },
    };
}

function createFakeEvents(): { events: DockerEngineEventSource; emitChange: (action?: string) => void; disposed: () => boolean } {
    let listener: ((value: unknown) => void) | undefined;
    let isDisposed = false;
    const events: DockerEngineEventSource = async request => {
        listener = request.event;
        return {
            async dispose() {
                isDisposed = true;
                listener = undefined;
            },
        };
    };
    return {
        events,
        emitChange: (action = 'die') => listener?.({ Type: 'container', Actor: { ID: CONTAINER_ID }, Action: action }),
        disposed: () => isDisposed,
    };
}

function createOwner() {
    return createManagedServicesOwner({
        processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
        dependencies: Object.freeze({}) as never,
        resolveScope: scope => scope,
    });
}

function custodianRequest(target: { serverId: string; machineId: string }, accountId: string, machineId: string, current: boolean) {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'home-fixture',
        binding: {
            accountId,
            custodianAccountId: 'owner',
            authentication: { kind: 'terminal', tokenEpoch: 1 },
            accountEncryptionMode: 'plain',
            serverIdentityId: target.serverId,
            machineId,
            installationId: 'installation',
            actionId: 'machines.services.list',
            requestId: 'fixture-list',
            requestEnvelopeDigest: 'a'.repeat(43),
            target: { kind: 'machine', machineId },
        },
    });
    const requester = { authorization, isCustodyCurrent: async () => current, savedSecretOperationContext: undefined };
    const projection = {
        accountId,
        serverId: target.serverId,
        accountEncryptionMode: 'plain' as const,
        projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: size => new Uint8Array(size) }),
        [requesterActionContext]: requester as unknown as RequesterAccountActionContext,
    };
    const context: ActionExecutorContext = {
        surface: 'cli',
        authority: 'present_user',
        serverId: target.serverId,
        externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: projection },
    };
    return { requesterAccountId: accountId, context };
}

describe('installedInfrastructureObservation (cloudflared + tailscaled)', () => {
    it('observes an owned cloudflared container through the managed-services owner, transitions on Docker events, and detaches without stopping', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-cf' };
        const lifetime = new AbortController();
        let currentRow = cloudflaredContainerRow({ running: true, status: 'running' });
        const fakeEvents = createFakeEvents();
        const commands: string[][] = [];
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            engineId: 'engine-cf-1',
            async run(request) {
                commands.push([request.command, ...request.args]);
                if (request.command === 'docker' && request.args[0] === 'container' && request.args[1] === 'ls') {
                    return { exitCode: 0, stdout: `${JSON.stringify(CONTAINER_ID)}\n`, stderr: '' };
                }
                if (request.command === 'docker' && (request.args[0] === 'container' && request.args[1] === 'inspect' || request.args[0] === 'inspect')) {
                    return { exitCode: 0, stdout: JSON.stringify([currentRow]), stderr: '' };
                }
                if (request.command === 'docker' && request.args[0] === 'info') {
                    return { exitCode: 0, stdout: 'engine-cf-1\n', stderr: '' };
                }
                return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
            },
            openDockerEvents: () => fakeEvents.events,
        };

        const declarationChanges: string[] = [];
        const unsubChanges = observeInstalledInfrastructureDeclarationChanges(machineId => declarationChanges.push(machineId));
        try {
            const read = await readInstalledCloudflaredService(target.machineId, lifetime.signal, io);
            expect(read.status).toBe('ready');
            if (read.status !== 'ready') return;

            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'cloudflared' }, [read.declaration]);
            const [handle] = owner.listInfrastructureServices();
            expect(handle).toBeDefined();
            const initialRow = MachineServiceRowV1Schema.parse(owner.machineServiceRows.read(handle!));
            expect(initialRow).toMatchObject({
                serviceId: 'cloudflared',
                authority: 'infrastructure',
                lifecyclePurpose: 'infrastructure',
                state: 'running',
                native: { phase: 'running', readiness: 'not_reported' },
                capabilities: { exec: false, start: false, stop: false, restart: false, logs: false, accounting: false },
            });

            // Transition running -> stopped via Docker event
            currentRow = cloudflaredContainerRow({ running: false, status: 'exited' });
            fakeEvents.emitChange();
            await vi.waitFor(() => {
                expect(owner.machineServiceRows.read(handle!)).toMatchObject({
                    state: 'stopped',
                    native: { phase: 'stopped', readiness: 'not_ready' },
                    health: { status: 'down', freshness: 'current', reason: 'stopped' },
                });
            });

            // Config drift triggers declaration change notification
            expect(declarationChanges).toEqual([]);
            currentRow = cloudflaredContainerRow({ running: true, status: 'running', foreign: true });
            fakeEvents.emitChange();
            await vi.waitFor(() => expect(declarationChanges).toEqual([target.machineId]));

            // Custody disclosure guard: only current custodian of exact Machine
            await expect(selectVisibleMachineProjectServices(target, [handle!], custodianRequest(target, 'owner', target.machineId, true)))
                .resolves.toEqual([handle!]);
            await expect(selectVisibleMachineProjectServices(target, [handle!], custodianRequest(target, 'guest', target.machineId, true)))
                .resolves.toEqual([]);
            await expect(selectVisibleMachineProjectServices(target, [handle!], custodianRequest(target, 'owner', target.machineId, false)))
                .resolves.toEqual([]);

            // Withdrawal detaches watcher without issuing docker stop/rm
            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'cloudflared' }, []);
            expect(owner.listInfrastructureServices()).toEqual([]);
            expect(fakeEvents.disposed()).toBe(true);
            expect(commands.some(cmd => cmd.includes('stop') || cmd.includes('rm'))).toBe(false);
        } finally {
            unsubChanges();
            lifetime.abort();
            await owner.dispose();
        }
    });

    it('returns absent for cloudflared when only foreign containers exist', async () => {
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            engineId: 'engine-cf-1',
            async run(request) {
                if (request.command === 'docker' && request.args[0] === 'container' && request.args[1] === 'ls') {
                    return { exitCode: 0, stdout: `${JSON.stringify(CONTAINER_ID)}\n`, stderr: '' };
                }
                if (request.command === 'docker' && request.args[0] === 'container' && request.args[1] === 'inspect') {
                    return { exitCode: 0, stdout: JSON.stringify([cloudflaredContainerRow({ foreign: true })]), stderr: '' };
                }
                return { exitCode: 1, stdout: '', stderr: '' };
            },
        };
        const read = await readInstalledCloudflaredService('machine-cf', new AbortController().signal, io);
        expect(read).toEqual({ status: 'absent' });
    });

    it('observes tailscaled.service via unit-scoped systemd D-Bus PropertiesChanged without idle systemctl spawns and degrades on disconnect', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-ts' };
        const lifetime = new AbortController();
        let unitState = { load: 'loaded', active: 'active', sub: 'running' };
        let systemctlCalls = 0;
        let monitoredUnit: string | undefined;
        let emitMonitor: ((event: SystemdUnitMonitorEvent) => void) | undefined;
        let monitorDisposed = false;
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            async run(request) {
                if (request.command === 'systemctl') {
                    systemctlCalls += 1;
                    return {
                        exitCode: 0,
                        stdout: `LoadState=${unitState.load}\nActiveState=${unitState.active}\nSubState=${unitState.sub}\nActiveEnterTimestamp=Mon 2026-11-02 13:00:02 UTC\n`,
                        stderr: '',
                    };
                }
                if (request.command === 'journalctl') {
                    return {
                        exitCode: 0,
                        stdout: 'File path: /var/log/journal/test/system.journal\nFile ID: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nBoot ID: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n',
                        stderr: '',
                    };
                }
                return { exitCode: 1, stdout: '', stderr: 'unexpected' };
            },
            async openSystemdUnitMonitor(unit, onEvent) {
                monitoredUnit = unit;
                emitMonitor = onEvent;
                return {
                    async dispose() {
                        monitorDisposed = true;
                        emitMonitor = undefined;
                    },
                };
            },
        };

        try {
            const read = await readInstalledTailscaledService(target.machineId, lifetime.signal, io);
            expect(read.status).toBe('ready');
            if (read.status !== 'ready') return;

            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'tailscaled' }, [read.declaration]);
            expect(monitoredUnit).toBe('tailscaled.service');
            expect(systemctlCalls).toBe(1);
            const [handle] = owner.listInfrastructureServices();
            expect(handle).toBeDefined();
            const runningRow = MachineServiceRowV1Schema.parse(owner.machineServiceRows.read(handle!));
            expect(runningRow).toMatchObject({
                serviceId: 'tailscaled',
                authority: 'infrastructure',
                lifecyclePurpose: 'infrastructure',
                state: 'running',
                native: { phase: 'running', readiness: 'not_reported' },
                capabilities: { exec: false, start: false, stop: false, restart: false, logs: false, accounting: false },
            });
            expect(runningRow.unavailableReason).toBeUndefined();

            // Transition running -> stopped triggered by unit-scoped PropertiesChanged
            unitState = { load: 'loaded', active: 'inactive', sub: 'dead' };
            emitMonitor?.({ kind: 'changed' });
            await vi.waitFor(() => {
                expect(owner.machineServiceRows.read(handle!)).toMatchObject({
                    state: 'stopped',
                    native: { phase: 'stopped', readiness: 'not_ready' },
                    health: { status: 'down', freshness: 'current', reason: 'stopped' },
                });
            });
            expect(systemctlCalls).toBe(2);

            // Unexpected monitor disconnect degrades freshness to unavailable + state unknown (never frozen current)
            emitMonitor?.({ kind: 'closed', exitCode: 1, stderr: 'Connection reset by peer' });
            await vi.waitFor(() => {
                expect(owner.machineServiceRows.read(handle!)).toMatchObject({
                    state: 'unknown',
                    unavailableReason: 'unavailable',
                    native: { phase: 'unknown' },
                    health: { status: 'unknown', freshness: 'unavailable', reason: 'unavailable' },
                });
            });

            // Custody disclosure guard
            await expect(selectVisibleMachineProjectServices(target, [handle!], custodianRequest(target, 'owner', target.machineId, true)))
                .resolves.toEqual([handle!]);
            await expect(selectVisibleMachineProjectServices(target, [handle!], custodianRequest(target, 'guest', target.machineId, true)))
                .resolves.toEqual([]);

            // Withdrawal disposes monitor
            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'tailscaled' }, []);
            expect(owner.listInfrastructureServices()).toEqual([]);
            expect(monitorDisposed).toBe(true);
        } finally {
            lifetime.abort();
            await owner.dispose();
        }
    });

    it('falls back to unknown + unavailable when the tailscaled systemd unit monitor cannot attach (never frozen current)', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-ts-nomon' };
        const lifetime = new AbortController();
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            async run(request) {
                if (request.command === 'systemctl') {
                    return { exitCode: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n', stderr: '' };
                }
                if (request.command === 'journalctl') {
                    return { exitCode: 0, stdout: 'File path: /var/log/journal/test/system.journal\n', stderr: '' };
                }
                return { exitCode: 1, stdout: '', stderr: '' };
            },
            async openSystemdUnitMonitor() {
                throw Object.assign(new Error('spawn busctl ENOENT'), { code: 'ENOENT' });
            },
        };

        try {
            const read = await readInstalledTailscaledService(target.machineId, lifetime.signal, io);
            expect(read.status).toBe('ready');
            if (read.status !== 'ready') return;

            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'tailscaled' }, [read.declaration]);
            const [handle] = owner.listInfrastructureServices();
            expect(handle).toBeDefined();
            const row = MachineServiceRowV1Schema.parse(owner.machineServiceRows.read(handle!));
            expect(row).toMatchObject({
                serviceId: 'tailscaled',
                state: 'unknown',
                unavailableReason: 'unavailable',
                native: { phase: 'unknown' },
                health: { status: 'unknown', observedAtMs: null, freshness: 'unavailable', reason: 'unavailable' },
            });
            expect(row.health?.freshness).not.toBe('current');
            expect(row.state).not.toBe('running');
        } finally {
            lifetime.abort();
            await owner.dispose();
        }
    });

    it('reports tailscaled state as unknown with visible denied refusal when the system journal refuses access, never healthy', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-ts-denied' };
        const lifetime = new AbortController();
        const monitorSpy = vi.fn();
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            async run(request) {
                if (request.command === 'systemctl') {
                    // Even when systemctl reports active/running, system journal refusal MUST prevent showing healthy!
                    return {
                        exitCode: 0,
                        stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\nActiveEnterTimestamp=Mon 2026-11-02 13:00:02 UTC\n',
                        stderr: '',
                    };
                }
                if (request.command === 'journalctl') {
                    return {
                        exitCode: 1,
                        stdout: '',
                        stderr: 'No journal files were opened due to insufficient permissions.\n',
                    };
                }
                return { exitCode: 1, stdout: '', stderr: '' };
            },
            openSystemdUnitMonitor: monitorSpy,
        };

        try {
            const read = await readInstalledTailscaledService(target.machineId, lifetime.signal, io);
            expect(read.status).toBe('ready');
            if (read.status !== 'ready') return;

            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'tailscaled' }, [read.declaration]);
            expect(monitorSpy).not.toHaveBeenCalled();
            const [handle] = owner.listInfrastructureServices();
            expect(handle).toBeDefined();
            const row = MachineServiceRowV1Schema.parse(owner.machineServiceRows.read(handle!));
            expect(row).toMatchObject({
                serviceId: 'tailscaled',
                authority: 'infrastructure',
                lifecyclePurpose: 'infrastructure',
                state: 'unknown',
                unavailableReason: 'denied',
                native: { phase: 'unknown', readiness: 'not_reported' },
                health: { status: 'unknown', observedAtMs: null, freshness: 'unavailable', reason: 'denied' },
            });
            expect(row.state).not.toBe('healthy');
            expect(row.state).not.toBe('running');
            expect(row.health?.status).not.toBe('up');
        } finally {
            lifetime.abort();
            await owner.dispose();
        }
    });

    it('reports tailscaled state as unknown with visible denied refusal when systemctl returns EACCES / permission denied', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-ts-eacces' };
        const lifetime = new AbortController();
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            async run(request) {
                if (request.command === 'systemctl') {
                    return { exitCode: 1, stdout: '', stderr: 'Failed to connect to bus: Permission denied (EACCES)\n' };
                }
                return { exitCode: 1, stdout: '', stderr: '' };
            },
        };

        try {
            const read = await readInstalledTailscaledService(target.machineId, lifetime.signal, io);
            expect(read.status).toBe('ready');
            if (read.status !== 'ready') return;

            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'tailscaled' }, [read.declaration]);
            const [handle] = owner.listInfrastructureServices();
            expect(handle).toBeDefined();
            const row = MachineServiceRowV1Schema.parse(owner.machineServiceRows.read(handle!));
            expect(row).toMatchObject({
                serviceId: 'tailscaled',
                state: 'unknown',
                unavailableReason: 'denied',
                native: { phase: 'unknown' },
                health: { status: 'unknown', freshness: 'unavailable', reason: 'denied' },
            });
        } finally {
            lifetime.abort();
            await owner.dispose();
        }
    });

    it('returns absent for tailscaled when LoadState is not-found or on non-linux platforms', async () => {
        const notFoundIo: InstalledInfrastructureIo = {
            platform: 'linux',
            async run() {
                return { exitCode: 0, stdout: 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n', stderr: '' };
            },
        };
        expect(await readInstalledTailscaledService('machine-ts', new AbortController().signal, notFoundIo))
            .toEqual({ status: 'absent' });

        const darwinIo: InstalledInfrastructureIo = {
            platform: 'darwin',
            async run() { throw new Error('should not execute on darwin'); },
        };
        expect(await readInstalledTailscaledService('machine-ts', new AbortController().signal, darwinIo))
            .toEqual({ status: 'absent' });
    });

    it('reconciles caddy, cloudflared, and tailscaled independently through readInstalledInfrastructureServices', async () => {
        const fakeEvents = createFakeEvents();
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            engineId: 'engine-cf-1',
            async run(request) {
                if (request.command === 'docker' && request.args[0] === 'container' && request.args[1] === 'ls') {
                    return { exitCode: 0, stdout: `${JSON.stringify(CONTAINER_ID)}\n`, stderr: '' };
                }
                if (request.command === 'docker' && (request.args[0] === 'container' && request.args[1] === 'inspect' || request.args[0] === 'inspect')) {
                    return { exitCode: 0, stdout: JSON.stringify([cloudflaredContainerRow({ running: true })]), stderr: '' };
                }
                if (request.command === 'docker' && request.args[0] === 'info') {
                    return { exitCode: 0, stdout: 'engine-1\n', stderr: '' };
                }
                if (request.command === 'systemctl') {
                    return { exitCode: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n', stderr: '' };
                }
                if (request.command === 'journalctl') {
                    return { exitCode: 1, stdout: '', stderr: 'No journal files were opened due to insufficient permissions.\n' };
                }
                return { exitCode: 1, stdout: '', stderr: 'not found' };
            },
            openDockerEvents: () => fakeEvents.events,
        };
        const sources = await readInstalledInfrastructureServices('machine-all', new AbortController().signal, {
            io,
            readCaddy: async () => ({ status: 'absent' }),
        });
        expect(sources.map(s => [s.sourceId, s.status])).toEqual([
            ['caddy', 'absent'],
            ['cloudflared', 'ready'],
            ['tailscaled', 'ready'],
        ]);
    });

    it('excludes custodian-only infrastructure services from shared Machine summary counts', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-summary' };
        const lifetime = new AbortController();
        const summaries: Parameters<NonNullable<Parameters<typeof createMachineServicesRuntime>[0]['onSummary']>>[0][] = [];
        const spy = vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry').mockReturnValue({
            registry: { projectManagedServices: owner },
            release: async () => {},
        } as never);
        const runtime = createMachineServicesRuntime({
            target,
            readMetadata: () => ({ status: 'ready', metadata: {} }),
            captureMetadataPort: () => { throw new Error('unused'); },
            onSummary: summary => summaries.push(summary),
        });
        try {
            await runtime.reconcile();
            expect(summaries).toEqual([{ running: 0, failing: 0 }]);

            const running = { phase: 'running' as const, readiness: 'not_reported' as const, endpoint: null };
            const stopped = { phase: 'stopped' as const, readiness: 'not_ready' as const, endpoint: null };
            let push: ((obs: typeof running | typeof stopped) => void) | undefined;
            await owner.reconcileInfrastructureServices({ ...target, sourceId: 'tailscaled' }, [{
                identity: { kind: 'infrastructure', machineId: target.machineId, serviceId: 'tailscaled', declarationRevision: 'rev-1' },
                name: 'Tailscale',
                signal: lifetime.signal,
                lifecycle: {
                    async inspect() { return running; },
                    async observe(listener) { push = listener; listener(running); return { async dispose() {} }; },
                },
            }]);
            push?.(stopped);
            expect(owner.listInfrastructureServices()).toHaveLength(1);
            // Shared summary stays { running: 0, failing: 0 } — infrastructure rows never leak into non-custodian summary counts.
            expect(summaries).toEqual([{ running: 0, failing: 0 }]);
        } finally {
            spy.mockRestore();
            lifetime.abort();
            await runtime.dispose();
            await owner.dispose();
        }
    });
});
