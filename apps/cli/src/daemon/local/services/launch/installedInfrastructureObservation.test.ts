import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { nativeCaddyImage } from '@happier-dev/cli-common/machineSetup';
import { createOwnServerDockerBoundary } from '@/deployments/targets/ownServer/ownServerDeployment.testkit';
import { readInstalledCaddyService } from './installedCaddyObservation';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor, MachineServiceRowV1Schema, type ActionExecutorContext } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { requesterActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createMachineServiceControlAction } from '@/session/actions/cliActionDeps/machineServiceControl';
import { createMachineServicesRuntime } from './machineServices';
import { selectVisibleMachineProjectServices } from './machineServiceDisclosure';
import {
    openSystemdUnitDbusMonitor,
    readInstalledCloudflaredService,
    readInstalledInfrastructureServices,
    readInstalledTailscaledService,
    systemdUnitObjectPath,
    type InstalledInfrastructureIo,
    type SystemdUnitMonitorEvent,
} from './installedInfrastructureObservation';
import { observeInstalledInfrastructureDeclarationChanges } from './installedInfrastructureDeclarationChanges';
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
        isCurrent: async () => current,
        readArtifact: async () => { throw new Error('No artifact read'); },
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

            // Transient systemctl failure marks unavailable, then a later successful refresh clears unavailableReason (F2)
            let failOnce = true;
            const origRun = io.run;
            (io as { run: InstalledInfrastructureIo['run'] }).run = async request => {
                if (failOnce && request.command === 'systemctl') {
                    failOnce = false;
                    return { exitCode: 1, stdout: '', stderr: 'transient dbus timeout' };
                }
                return origRun(request);
            };
            emitMonitor?.({ kind: 'changed' });
            await vi.waitFor(() => {
                expect(owner.machineServiceRows.read(handle!)).toMatchObject({
                    state: 'unknown',
                    unavailableReason: 'unavailable',
                    health: { status: 'unknown', freshness: 'unavailable', reason: 'unavailable' },
                });
            });
            unitState = { load: 'loaded', active: 'active', sub: 'running' };
            emitMonitor?.({ kind: 'changed' });
            await vi.waitFor(() => {
                const recovered = owner.machineServiceRows.read(handle!);
                expect(recovered).toMatchObject({
                    state: 'running',
                    native: { phase: 'running', readiness: 'not_reported' },
                });
                expect(recovered.unavailableReason).toBeUndefined();
                expect(recovered.health?.freshness).toBe('current');
            });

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

    it('reports tailscaled state as unknown with visible denied refusal when systemd D-Bus refuses Subscribe/AddMatch, never healthy', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-ts-denied' };
        const lifetime = new AbortController();
        const io: InstalledInfrastructureIo = {
            platform: 'linux',
            async run(request) {
                if (request.command === 'systemctl') {
                    return {
                        exitCode: 0,
                        stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\nActiveEnterTimestamp=Mon 2026-11-02 13:00:02 UTC\n',
                        stderr: '',
                    };
                }
                return { exitCode: 1, stdout: '', stderr: '' };
            },
            async openSystemdUnitMonitor() {
                throw Object.assign(new Error('D-Bus call rejected: org.freedesktop.DBus.Error.AccessDenied'), { code: 'EACCES' });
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

    it.skipIf(process.platform !== 'linux')('authenticates unprivileged D-Bus Subscribe + AddMatch over Unix socket, ignores NameAcquired, and delivers unit PropertiesChanged', async () => {
        const pad8 = (n: number) => (8 - (n % 8)) % 8;
        const dbusStr = (s: string) => {
            const b = Buffer.from(s, 'utf8');
            const out = Buffer.alloc(4 + b.length + 1);
            out.writeUInt32LE(b.length, 0);
            b.copy(out, 4);
            return out;
        };
        const u32Field = (code: number, value: number) => {
            const out = Buffer.alloc(8);
            out[0] = code; out[1] = 1; out[2] = 0x75; out[3] = 0; // sig 'u'
            out.writeUInt32LE(value, 4);
            return out;
        };
        const strField = (code: number, sig: 'o' | 's', value: string) => {
            const hdr = Buffer.from([code, 1, sig.charCodeAt(0), 0]);
            return Buffer.concat([hdr, dbusStr(value)]);
        };
        const buildMsg = (type: number, serial: number, fields: Buffer[]) => {
            const parts: Buffer[] = [];
            let len = 0;
            for (const f of fields) {
                const p = pad8(len);
                if (p) { parts.push(Buffer.alloc(p)); len += p; }
                parts.push(f); len += f.length;
            }
            const fBuf = Buffer.concat(parts);
            const hdr = Buffer.alloc(16);
            hdr[0] = 0x6c; hdr[1] = type; hdr[2] = 0; hdr[3] = 1;
            hdr.writeUInt32LE(0, 4);
            hdr.writeUInt32LE(serial, 8);
            hdr.writeUInt32LE(fBuf.length, 12);
            return Buffer.concat([hdr, fBuf, Buffer.alloc(pad8(16 + fBuf.length))]);
        };

        const dir = await mkdtemp(join(tmpdir(), 'happier-dbus-test-'));
        const sockPath = join(dir, 'system_bus_socket');
        let clientSocket: Socket | undefined;
        let denySubscribe = false;
        const server = createServer(socket => {
            clientSocket = socket;
            let auth = false;
            let buf: Buffer = Buffer.alloc(0);
            let outSerial = 1;
            socket.on('data', chunk => {
                buf = Buffer.concat([buf, chunk]);
                if (!auth) {
                    const idx = buf.indexOf('\r\n');
                    if (idx < 0) return;
                    buf = buf.subarray(idx + 2);
                    auth = true;
                    socket.write('OK 0123456789abcdef\r\n');
                }
                if (buf.subarray(0, 7).toString('utf8') === 'BEGIN\r\n') {
                    buf = buf.subarray(7);
                }
                while (buf.length >= 16) {
                    const bodyLen = buf.readUInt32LE(4);
                    const reqSerial = buf.readUInt32LE(8);
                    const fieldsLen = buf.readUInt32LE(12);
                    const total = 16 + fieldsLen + pad8(16 + fieldsLen) + bodyLen;
                    if (buf.length < total) break;
                    buf = buf.subarray(total);
                    if (reqSerial === 3 && denySubscribe) {
                        socket.write(buildMsg(3, outSerial++, [u32Field(5, 3), strField(4, 's', 'org.freedesktop.DBus.Error.AccessDenied')]));
                    } else {
                        socket.write(buildMsg(2, outSerial++, [u32Field(5, reqSerial)]));
                        if (reqSerial === 1) {
                            // Emit unrelated NameAcquired signal right after Hello — must be ignored!
                            socket.write(buildMsg(4, outSerial++, [
                                strField(1, 'o', '/org/freedesktop/DBus'),
                                strField(2, 's', 'org.freedesktop.DBus'),
                                strField(3, 's', 'NameAcquired'),
                            ]));
                        }
                    }
                }
            });
        });
        await new Promise<void>(resolve => server.listen(sockPath, resolve));
        const events: SystemdUnitMonitorEvent[] = [];
        const ac = new AbortController();
        try {
            const handle = await openSystemdUnitDbusMonitor('tailscaled.service', e => events.push(e), ac.signal, sockPath);
            expect(events).toEqual([]);
            // Push PropertiesChanged for tailscaled.service
            clientSocket?.write(buildMsg(4, 99, [
                strField(1, 'o', systemdUnitObjectPath('tailscaled.service')),
                strField(2, 's', 'org.freedesktop.DBus.Properties'),
                strField(3, 's', 'PropertiesChanged'),
            ]));
            await vi.waitFor(() => expect(events).toEqual([{ kind: 'changed' }]));
            await handle.dispose();

            // Oversized D-Bus frame (> 1 MiB) closes the monitor and degrades tailscaled cleanly to unknown/unavailable
            const owner = createOwner();
            const target = { serverId: 'home', machineId: 'machine-ts-overflow' };
            try {
                const read = await readInstalledTailscaledService(target.machineId, ac.signal, {
                    platform: 'linux',
                    async run(request) {
                        if (request.command === 'systemctl') {
                            return { exitCode: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\n', stderr: '' };
                        }
                        return { exitCode: 1, stdout: '', stderr: '' };
                    },
                    openSystemdUnitMonitor: (unit, onEvent, sig) => openSystemdUnitDbusMonitor(unit, onEvent, sig, sockPath),
                });
                expect(read.status).toBe('ready');
                if (read.status === 'ready') {
                    await owner.reconcileInfrastructureServices({ ...target, sourceId: 'tailscaled' }, [read.declaration]);
                    const [infraHandle] = owner.listInfrastructureServices();
                    expect(owner.machineServiceRows.read(infraHandle!)).toMatchObject({ state: 'running' });
                    // Send a 16-byte D-Bus header declaring a 2 MiB body
                    const oversizedHeader = Buffer.alloc(16);
                    oversizedHeader[0] = 0x6c; oversizedHeader[1] = 4; oversizedHeader[3] = 1;
                    oversizedHeader.writeUInt32LE(2 * 1024 * 1024, 4);
                    oversizedHeader.writeUInt32LE(100, 8);
                    oversizedHeader.writeUInt32LE(0, 12);
                    clientSocket?.write(oversizedHeader);
                    await vi.waitFor(() => {
                        expect(owner.machineServiceRows.read(infraHandle!)).toMatchObject({
                            state: 'unknown',
                            unavailableReason: 'unavailable',
                            health: { status: 'unknown', freshness: 'unavailable', reason: 'unavailable' },
                        });
                    });
                }
            } finally {
                await owner.dispose();
            }

            // Verify AccessDenied rejects with EACCES
            denySubscribe = true;
            await expect(openSystemdUnitDbusMonitor('tailscaled.service', () => {}, ac.signal, sockPath))
                .rejects.toMatchObject({ code: 'EACCES' });
        } finally {
            ac.abort();
            await new Promise<void>(resolve => server.close(() => resolve()));
            await rm(dir, { recursive: true, force: true });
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

    it('registers independent infrastructure rows and health when Caddy engine inspection becomes unavailable', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-caddy-engine-unavailable-'));
        const nativeCaddy = {
            Id: 'c'.repeat(64), Name: '/observed-caddy', State: { Running: true },
            Config: { Image: nativeCaddyImage, Labels: { 'dev.happier.machine-setup.recipe': 'caddy@1' },
                Cmd: ['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json'] },
            HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Mounts: [] },
            NetworkSettings: { Networks: {} },
        };
        const owner = createOwner();
        const lifetime = new AbortController();
        const target = { serverId: 'home', machineId: 'machine-all' };
        try {
            await createOwnServerDockerBoundary(directory, { nativeCaddy });
            vi.stubEnv('PATH', `${directory}${delimiter}${process.env.PATH ?? ''}`);
            // Control reaches the same real declaration and native engine readers.
            expect(await readInstalledCaddyService(target.machineId, lifetime.signal)).toMatchObject({ status: 'ready' });
            await createOwnServerDockerBoundary(directory, { nativeCaddy, engineId: '' });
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
                openSystemdUnitMonitor: async () => ({ async dispose() {} }),
            };
            const sources = await readInstalledInfrastructureServices(target.machineId, lifetime.signal, { io });
            expect(sources.map(s => [s.sourceId, s.status])).toEqual([
                ['caddy', 'unavailable'],
                ['cloudflared', 'ready'],
                ['tailscaled', 'ready'],
            ]);
            for (const source of sources) {
                if (source.status === 'unavailable') continue;
                await owner.reconcileInfrastructureServices({ ...target, sourceId: source.sourceId },
                    source.status === 'ready' ? source.declarations : []);
            }
            const handles = owner.listInfrastructureServices();
            expect(handles.map(handle => handle.serviceId).sort()).toEqual(['cloudflared', 'tailscaled']);
            const tailscaled = handles.find(handle => handle.serviceId === 'tailscaled');
            if (!tailscaled) throw new Error('Expected independent Tailscale registration');
            expect(owner.machineServiceRows.read(tailscaled)).toMatchObject({
                state: 'running', native: { phase: 'running' }, health: { freshness: 'current' },
            });
            const cancelled = new AbortController();
            const reason = new Error('Infrastructure observation cancelled');
            cancelled.abort(reason);
            await expect(readInstalledCaddyService(target.machineId, cancelled.signal)).rejects.toBe(reason);
        } finally {
            lifetime.abort();
            await owner.dispose();
            vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        }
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
            readMetadata: () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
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

    it('refuses machines.services.control stop against mounted infrastructure services with service_unavailable and keeps them running', async () => {
        const owner = createOwner();
        const target = { serverId: 'home', machineId: 'machine-infra-stop' };
        const lifetime = new AbortController();
        const spy = vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry').mockReturnValue({
            registry: { projectManagedServices: owner },
            release: async () => {},
        } as never);
        const stopCallbacks: Record<string, ReturnType<typeof vi.fn>> = {};
        const running = { phase: 'running' as const, readiness: 'not_reported' as const, endpoint: null };

        try {
            for (const [serviceId, name] of [
                ['caddy', 'Caddy'],
                ['cloudflared', 'Cloudflare Tunnel'],
                ['tailscaled', 'Tailscale'],
            ] as const) {
                const stopSpy = vi.fn(async () => ({ status: 'stopped' as const }));
                stopCallbacks[serviceId] = stopSpy;
                await owner.reconcileInfrastructureServices({ ...target, sourceId: serviceId }, [{
                    identity: { kind: 'infrastructure', machineId: target.machineId, serviceId, declarationRevision: `rev-${serviceId}` },
                    name,
                    signal: lifetime.signal,
                    lifecycle: Object.assign({
                        async inspect() { return running; },
                        async observe(listener: (obs: typeof running) => void) { listener(running); return { async dispose() {} }; },
                    }, { stop: stopSpy }),
                }]);
            }

            const mounted = owner.listInfrastructureServices();
            expect(mounted.map(handle => handle.serviceId).sort()).toEqual(['caddy', 'cloudflared', 'tailscaled']);

            const executor = createActionExecutor({
                machineServiceScope: async ({ input }) => ({ kind: 'machine', machineId: input.machineId }),
                machineServiceControl: createMachineServiceControlAction({
                    directMachineId: target.machineId,
                    serverId: target.serverId,
                    callMachineAction: async () => { throw new Error('Direct machine service control must not re-enter Machine RPC'); },
                    admit: async () => null,
                    assertCurrent: async () => {},
                    canControlEnvironment: async () => true,
                }),
            });

            for (const handle of mounted) {
                const result = await executor.execute('machines.services.control', {
                    serverId: target.serverId,
                    machineId: target.machineId,
                    serviceId: handle.serviceId,
                    expectedGeneration: handle.instanceId,
                    operation: 'stop',
                }, {
                    surface: 'ui',
                    authority: 'present_user',
                    serverId: target.serverId,
                    operationAcceptance: { actionId: 'machines.services.control', operationId: `op-stop-${handle.serviceId}`, accept: () => {} },
                });

                expect(result).toMatchObject({ ok: false, errorCode: 'service_unavailable' });
                expect(stopCallbacks[handle.serviceId]).not.toHaveBeenCalled();
                expect(handle.isCurrent()).toBe(true);
                expect(owner.machineServiceRows.read(handle)).toMatchObject({
                    serviceId: handle.serviceId,
                    authority: 'infrastructure',
                    state: 'running',
                    capabilities: { stop: false },
                });
            }
        } finally {
            spy.mockRestore();
            lifetime.abort();
            await owner.dispose();
        }
    });
});
