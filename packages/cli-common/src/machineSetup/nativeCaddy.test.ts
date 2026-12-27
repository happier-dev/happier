import { mkdtemp, mkdir, readFile, rm, writeFile, lstat, chmod } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import * as net from 'node:net';
import { createNativeCaddyAdminExchange, createNativeCaddySetupInput } from './nativeCaddy.js';
import { afterEach, expect, it, vi } from 'vitest';
import { DeploymentDomainMachineTopologyV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { getRelayAccessProvider } from '../relayAccess/registry.js';
import { applyMachineSetupEffectPlan, checkMachineSetupEffectPlan } from './index.js';
import { createMachineSetupNativeBackend, type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from './nativeBackend.js';
import { checkNativeCaddyPortAvailability, chooseNativeCaddyPublicAddress, ensureNativeCaddyContainer, nativeCaddyImage, nativeCaddyTelemetryNetwork, nativeCaddyProfile, readCaddyContainerFirewallExposures, observeNativeCaddyContainer, observeNativeCaddyFirewallBindings, observeNativeCaddyRetainedNetwork, createNativeCaddyBindings, connectNativeCaddyNetworks, disconnectNativeCaddyNetworks, hashNativeCaddyPassword, createCaddyContainerSetupSteps, type NativeCaddySetupInput } from './nativeCaddy.js';

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))));
    await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});
const ok = (stdout = ''): MachineSetupNativeCommandResult => ({ code: 0, stdout, stderr: '' });
const basis = { kind: 'bootstrap' as const, managedId: 'm-a', operationId: 'op-a', admittedInputDigest: 'a'.repeat(64) };

it('detects a foreign host listener before producing native Caddy effects', async () => {
    const listener = createServer(); servers.push(listener);
    await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected native TCP listener');
    const f = await fixture(false);
    const result = await checkNativeCaddyPortAvailability({ ...f.input, publicBindings: [{
        ...nativeCaddyProfile.publicPortRequirements[0], requirementId: nativeCaddyProfile.publicPortRequirements[0].id,
        hostAddress: '127.0.0.1', hostPort: address.port,
    }] }, { run: async () => ok(''), readLocalListeners: async port => [
        { address: '127.0.0.1', port: port ?? address.port, name: 'local-proxy' },
    ] });
    expect(result).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict', details: {
        failure: { reason: 'port_in_use', port: address.port },
    } });
    if (result.status !== 'unavailable') throw new Error('Expected port conflict');
    expect(result.details?.remedy).toContain('local-proxy');
    expect(result.details?.remedy).toMatch(/Tunnel/);
    expect(result.details?.remedy).toMatch(/stop/);
    expect(f.commands).toEqual([]);
    // A supplied remote endpoint has no authority over this process's sockets.
    expect(await checkNativeCaddyPortAvailability({ ...f.input, dockerHost: 'ssh://remote-engine', publicBindings: [{
        ...nativeCaddyProfile.publicPortRequirements[0], requirementId: nativeCaddyProfile.publicPortRequirements[0].id,
        hostAddress: '127.0.0.1', hostPort: address.port,
    }] }, { run: async () => ok('') })).toEqual({ status: 'ready' });
});

it('detects Docker publications without relying on a host docker-proxy listener and exempts owned Caddy publications', async () => {
    const f = await fixture(false);
    const input = { ...f.input, publicBindings: nativeCaddyProfile.publicPortRequirements.map(binding => ({ ...binding,
        requirementId: binding.id, hostAddress: '0.0.0.0' })) };
    const result = await checkNativeCaddyPortAvailability(input, { run: async command => {
        expect(command.args).not.toContain('create');
        expect(command.args).not.toContain('start');
        const format = command.args.find(arg => arg.includes('.NetworkSettings.Ports'));
        if (format) {
            const ports = { '8080/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }], '8443/tcp': [{ HostIp: '::', HostPort: '443' }] };
            return ok(JSON.stringify(format.includes('.Name') ? { name: '/foreign-proxy', ports } : ports));
        }
        if (command.args.includes('--all')) return ok('');
        return ok('"foreign-proxy"\n');
    } });
    expect(result).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict', details: {
        failure: { reason: 'port_in_use', port: 80 }, remedy: expect.stringContaining('Docker container foreign-proxy'),
    } });
    await f.setup();
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    expect(await checkNativeCaddyPortAvailability(input, { run: f.run })).toEqual({ status: 'ready' });
});

it('does not treat permission to bind privileged ports as occupied-port evidence', async () => {
    vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server) {
        queueMicrotask(() => this.emit('error', Object.assign(new Error('private native output'), { code: 'EACCES' })));
        return this;
    });
    const f = await fixture(false);
    expect(await checkNativeCaddyPortAvailability({ ...f.input, publicBindings: [{
        ...nativeCaddyProfile.publicPortRequirements[0], requirementId: nativeCaddyProfile.publicPortRequirements[0].id,
        hostAddress: '0.0.0.0',
    }] }, { run: async () => ok('') })).toEqual({ status: 'ready' });
});

it('uses one native listener snapshot when privileged bind probes are denied', async () => {
    vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server) {
        queueMicrotask(() => this.emit('error', Object.assign(new Error('native bind denied'), { code: 'EACCES' })));
        return this;
    });
    const f = await fixture(false);
    const readLocalListeners = vi.fn(async () => [{ address: '127.0.0.3', port: 443 }]);
    const result = await checkNativeCaddyPortAvailability({ ...f.input,
        publicBindings: nativeCaddyProfile.publicPortRequirements.map(binding => ({ ...binding,
            requirementId: binding.id, hostAddress: '0.0.0.0' })) }, {
        run: async () => ok(''), readLocalListeners,
    });
    expect(result).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict', details: {
        failure: { reason: 'port_in_use', port: 443 },
        remedy: expect.stringMatching(/Identify .* listener.*Tunnel/),
    } });
    expect(readLocalListeners.mock.calls).toEqual([[], [443]]);
});

it.skipIf(process.platform === 'win32')('publishes beside Tailscale on the address of the default route, and keeps that address afterwards', async () => {
    vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server) {
        queueMicrotask(() => this.emit('error', Object.assign(new Error('native bind denied'), { code: 'EACCES' })));
        return this;
    });
    const f = await fixture(false); await f.setup();
    const tailscale = { address: '100.70.80.90', port: 443, name: 'tailscaled' };
    const privateNetworks = [{ provider: { kind: 'builtin' as const, id: 'tailscale' as const }, networkIdentity: 'tailnet-a', displayName: null, dnsName: null,
        state: 'ready' as const, addresses: [tailscale.address], interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null }];
    const choose = (listeners: readonly { address: string; port: number; name?: string }[], defaultRoute: string | undefined = '203.0.113.7') =>
        chooseNativeCaddyPublicAddress({ ...f.input, privateNetworks }, { run: f.run, readLocalListeners: async () => listeners,
            readDefaultRouteAddress: async () => defaultRoute });
    const bindings = (hostAddress: string) => nativeCaddyProfile.publicPortRequirements.map(({ id, ...requirement }) => ({ ...requirement, requirementId: id, hostAddress }));

    expect(await choose([])).toBe('0.0.0.0');
    expect(await choose([{ address: tailscale.address, port: 8443 }])).toBe('0.0.0.0');
    // Something else also holds the port: publishing beside Tailscale would not help, so the refusal stays as it was.
    expect(await choose([tailscale, { address: '0.0.0.0', port: 443, name: 'nginx' }])).toBe('0.0.0.0');
    expect(await chooseNativeCaddyPublicAddress({ ...f.input, privateNetworks }, { run: f.run, readLocalListeners: async () => [tailscale],
        readDefaultRouteAddress: async () => undefined })).toBe('0.0.0.0');

    const address = await choose([tailscale]);
    const input = { ...f.input, publicBindings: bindings(address) };
    expect(await checkNativeCaddyPortAvailability(input, { run: f.run, readLocalListeners: async () => [tailscale] })).toEqual({ status: 'ready' });
    expect(await checkNativeCaddyPortAvailability(input, { run: f.run, readLocalListeners: async () => [tailscale, { address, port: 443, name: 'nginx' }] }))
        .toMatchObject({ status: 'unavailable', details: { remedy: expect.stringContaining('nginx') } });
    vi.restoreAllMocks();
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    expect(f.readContainer().HostConfig.PortBindings).toEqual({ '80/tcp': [{ HostIp: '203.0.113.7', HostPort: '80' }], '443/tcp': [{ HostIp: '203.0.113.7', HostPort: '443' }] });
    // Tailscale leaves, or the computer has another address: the container that is there keeps its own.
    expect(await choose([], '198.51.100.9')).toBe('203.0.113.7');
    f.readContainer().State = { Running: false, Status: 'exited' };
    expect(await choose([])).toBe('203.0.113.7');
});

it.skipIf(process.platform === 'win32')('prepares Caddy on a non-systemd fresh host with no Happier state parent and remains idempotent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-caddy-fresh-')); roots.push(root);
    const stateDirectory = join(root, 'happier', 'caddy');
    const adminDirectory = join(root, 'happier-caddy');
    const steps = createCaddyContainerSetupSteps({ containerName: 'happier-caddy', stateDirectory, adminDirectory,
        daemonGroup: userInfo().username, daemonGroupId: process.getgid!(), initialConfig: '{}', originPort: 8080, routedNetworks: [] })
        .map(step => 'path' in step && step.path.startsWith('/etc/tmpfiles.d')
            ? { ...step, path: join(root, step.path) } : step);
    await mkdir(join(root, 'etc'));
    // Local identity resolution is the OS boundary; directory creation, exact
    // ownership/modes, file publication and both interpreters stay real.
    const backend = createMachineSetupNativeBackend({ platform: 'linux', readNativeInit: async () => 'init', run: async command => {
        if (command.executable !== 'getent') throw new Error('Unexpected native command');
        return ok(command.args.includes('passwd')
            ? `${command.args.at(-1)}:x:${process.getuid!()}:${process.getgid!()}::/home/test:/bin/sh\n`
            : `${command.args.at(-1)}:x:${process.getgid!()}:\n`);
    } });
    for (let attempt = 0; attempt < 2; attempt++) {
        const plan = await checkMachineSetupEffectPlan({ basis, steps, backend });
        expect(await applyMachineSetupEffectPlan({ plan, backend })).toMatchObject({ status: 'applied' });
        expect(await readFile(join(stateDirectory, 'initial.json'), 'utf8')).toBe('{}');
        expect((await lstat(stateDirectory)).mode & 0o777).toBe(0o750);
        expect((await lstat(adminDirectory)).mode & 0o777).toBe(0o750);
    }
    await chmod(join(root, 'happier'), 0o700);
    const conflict = await checkMachineSetupEffectPlan({ basis, steps, backend });
    expect(await applyMachineSetupEffectPlan({ plan: conflict, backend })).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    expect((await lstat(join(root, 'happier'))).mode & 0o777).toBe(0o700);
});

async function inspectCaddyFromCatalog(run: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>, dockerHost?: string) {
    const provider = getRelayAccessProvider({ kind: 'builtin', id: 'caddy' });
    expect(provider?.inspect).toBeDefined();
    return provider.inspect!({ config: { provider: { kind: 'builtin', id: 'caddy' }, config: {}, credentialRefs: [] },
        ctx: { env: dockerHost ? { DOCKER_HOST: dockerHost } : {}, upstreamUrl: null, runCommand: async request => {
            const result = await run({ executable: request.command, args: [...request.args], signal: request.signal });
            return { command: request.command, args: request.args, exitCode: result.code ?? 1, stdout: result.stdout, stderr: result.stderr };
        } },
    });
}

it('hashes the exact password through native Caddy stdin and clears the encoded secret after settlement', async () => {
    const password = ' leading\r unicode🐙 trailing ';
    const bcryptHash = '$2a$14$' + 'a'.repeat(53);
    let bytes: Uint8Array | undefined;
    const result = await hashNativeCaddyPassword({ dockerHost: 'unix:///selected-docker.sock', containerId: 'owned-caddy-id', password }, {
        run: async command => {
            expect(command.executable).toBe('docker');
            expect(command.args).toEqual(['--host', 'unix:///selected-docker.sock', 'exec', '--interactive', 'owned-caddy-id',
                'caddy', 'hash-password', '--algorithm', 'bcrypt']);
            expect(command.args.join(' ')).not.toContain(password);
            expect(command.env).toBeUndefined();
            bytes = command.inputBytes;
            expect(Buffer.from(bytes!).toString('utf8')).toBe(password + '\n');
            return ok(bcryptHash + '\n');
        },
    });
    expect(result).toEqual({ status: 'ready', bcryptHash });
    expect(bytes?.every(byte => byte === 0)).toBe(true);
});

it.each(['', 'first\nsecond'])('refuses passwords outside native non-TTY line grammar without invoking Docker: %j', async password => {
    let calls = 0;
    expect(await hashNativeCaddyPassword({ containerId: 'owned-caddy-id', password }, { run: async () => { calls++; return ok(); } }))
        .toEqual({ status: 'unavailable', reason: 'domain_credential_unavailable' });
    expect(calls).toBe(0);
});

it('keeps native hashing failures sanitized, clears stdin bytes and leaves bcrypt length decisions to Caddy', async () => {
    const password = '🐙'.repeat(30);
    let bytes: Uint8Array | undefined;
    let calls = 0;
    expect(await hashNativeCaddyPassword({ containerId: 'owned-caddy-id', password }, { run: async command => {
        calls++;
        bytes = command.inputBytes;
        throw new Error(password);
    } })).toEqual({ status: 'unavailable', reason: 'native_effect_failed' });
    expect(calls).toBe(1);
    expect(bytes?.every(byte => byte === 0)).toBe(true);
    expect(await hashNativeCaddyPassword({ containerId: 'owned-caddy-id', password: 'valid' }, { run: async () => ok('not-bcrypt\n') }))
        .toEqual({ status: 'unavailable', reason: 'domain_credential_unavailable' });
});

async function fixture(privateNetwork = true, socketFixture = true, deferredAdmin = false) {
    // Unix socket paths have a platform byte limit; use a short owned root for
    // the actual transport fixture even under the executor's long TMPDIR.
    const root = await mkdtemp(socketFixture ? '/tmp/hc-' : join(tmpdir(), 'happier-caddy-')); roots.push(root);
    const input: NativeCaddySetupInput = {
        dockerHost: 'unix:///run/docker-selected.sock', containerName: 'happier-caddy',
        stateDirectory: join(root, 'state'), adminDirectory: join(root, 'admin'),
        daemonGroup: 'happier', daemonGroupId: process.getgid!(), originPort: 9381,
        initialConfig: JSON.stringify({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers: {} } } }),
        routedNetworks: ['routed-a', 'routed-b'],
        ...(privateNetwork ? { privateBinding: { interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], exposure: {
            requirementId: 'caddy-private', exposure: 'privateNetwork' as const, providerId: 'tailscale', networkIdentity: 'tailnet-a',
            hostAddress: '100.70.80.90', hostPort: 9381, containerPort: 9381, protocol: 'tcp' as const,
        } } } : {}),
    };
    // The separately executed native root fixture proves these produced setup
    // steps against real getent/chown. This Docker-boundary suite consumes the
    // real interpreter's settled no-op result, with no identity substitution.
    await mkdir(join(input.stateDirectory, 'config', 'caddy'), { recursive: true });
    const createdNetworks = new Set<string>();
    const commands: MachineSetupNativeCommand[] = [];
    type Container = { Id: string; Name: string; Config: { Image: string; Cmd: string[]; User: string; Labels: Record<string, string> };
        HostConfig: { NetworkMode: string; RestartPolicy: { Name: string }; Binds: null; Mounts: Array<{ Type: string; Source: string; Target: string; ReadOnly: boolean }>; PortBindings: Record<string, Array<{ HostIp: string; HostPort: string }>> };
        NetworkSettings: { Networks: Record<string, object>; Ports: Record<string, Array<{ HostIp: string; HostPort: string }>> }; State: { Running: boolean; Status?: string; ExitCode?: number; Error?: string } };
    let container: Container | undefined;
    let exitCode: number | undefined, exited: (() => void) | undefined;
    let loseCreateResponse = false;
    const run = async (command: MachineSetupNativeCommand): Promise<MachineSetupNativeCommandResult> => {
        commands.push(command);
        expect(command.executable).toBe('docker');
        if (command.args[0] === '--host') expect(command.args[1]).toBe(input.dockerHost);
        const args = command.args[0] === '--host' ? command.args.slice(2) : command.args;
        if (args[0] === 'container' && args[1] === 'ls') return ok(container ? JSON.stringify(container.Id) + '\n' : '');
        if (args[0] === 'container' && args[1] === 'inspect') return container ? ok(JSON.stringify([container])) : { code: 1, stdout: '', stderr: 'missing' };
        if (args[0] === 'container' && args[1] === 'create') {
            const mounts: Container['HostConfig']['Mounts'] = [];
            const labels: Record<string, string> = {};
            const portBindings: Container['HostConfig']['PortBindings'] = {};
            for (let i = 2; i < args.length; i++) {
                if (args[i] === '--mount') {
                    const parts = Object.fromEntries(args[++i]!.split(',').map(value => value.split('=')));
                    mounts.push({ Type: parts.type!, Source: parts.src!, Target: parts.dst!, ReadOnly: parts.readonly === 'true' });
                } else if (args[i] === '--label') { const [key, value] = args[++i]!.split('='); labels[key!] = value!; }
                else if (args[i] === '--publish') {
                    const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d+):(\d+\/tcp)$/.exec(args[++i]!);
                    if (!match) throw new Error('Invalid native publish binding');
                    portBindings[match[4]!] = [{ HostIp: (match[1] ?? match[2])!, HostPort: match[3]! }];
                }
            }
            container = { Id: 'owned-container-id', Name: `/${args[args.indexOf('--name') + 1]}`, Config: { Image: nativeCaddyImage, Cmd: [...args.slice(args.indexOf(nativeCaddyImage) + 1)],
                User: args[args.indexOf('--user') + 1]!, Labels: labels },
                HostConfig: { NetworkMode: args[args.indexOf('--network') + 1]!, RestartPolicy: { Name: args[args.indexOf('--restart') + 1]! }, Binds: null, Mounts: mounts, PortBindings: portBindings },
                NetworkSettings: { Networks: { [args[args.indexOf('--network') + 1]!]: { IPAddress: '172.18.0.2', GlobalIPv6Address: 'fd00:18::2' } }, Ports: portBindings }, State: { Running: false } };
            if (loseCreateResponse) throw new Error('lost Docker response');
            return ok(container.Id);
        }
        if (args[0] === 'network' && args[1] === 'create') { createdNetworks.add(args.at(-1)!); return ok(`network-id-${args.at(-1)}`); }
        if (args[0] === 'network' && args[1] === 'ls') return ok([...new Set(['routed-a', 'routed-b', ...createdNetworks, ...Object.keys(container?.NetworkSettings.Networks ?? {})])]
            .map(name => `network-id-${name} ${name}`).join('\n'));
        if (args[0] === 'network' && args[1] === 'connect') { container!.NetworkSettings.Networks[args[2]!] = { IPAddress: '172.19.0.2' }; return ok(); }
        if (args[0] === 'network' && args[1] === 'disconnect') {
            const attachment = Object.entries(container?.NetworkSettings.Networks ?? {})
                .find(([, value]) => Reflect.get(value, 'NetworkID') === args[2]);
            if (!container || container.Id !== args[3] || !attachment) return { code: 1, stdout: '', stderr: 'not attached' };
            delete container.NetworkSettings.Networks[attachment[0]];
            return ok();
        }
        if (args[0] === 'container' && args[1] === 'start') {
            if (container!.State.Error) {
                return { code: 1, stdout: '', stderr: container!.State.Error };
            }
            exitCode = undefined;
            container!.State.Running = true;
            if (!deferredAdmin && !adminServer && !await lstat(join(input.adminDirectory, 'admin.sock')).then(() => true, () => false)) {
                await serveAdmin(JSON.parse(input.initialConfig));
            }
            return ok(container!.Id);
        }
        if (args[0] === 'container' && args[1] === 'wait') return new Promise(resolve => {
            const finish = (result: MachineSetupNativeCommandResult) => {
                command.signal?.removeEventListener('abort', abort); exited = undefined; resolve(result);
            };
            const abort = () => finish({ code: 1, stdout: '', stderr: '' });
            exited = () => finish(ok(String(exitCode)));
            if (command.signal?.aborted) abort();
            else if (exitCode !== undefined) exited();
            else command.signal?.addEventListener('abort', abort, { once: true });
        });
        if (args[0] === 'container' && args[1] === 'stop') { container!.State.Running = false; return ok(); }
        if (args[0] === 'container' && args[1] === 'rm') { container = undefined; return ok(); }
        throw new Error(`Unexpected Docker operation: ${args[0]} ${args[1]}`);
    };
    const backend = createMachineSetupNativeBackend({ run });
    const unapproved = await checkMachineSetupEffectPlan({ basis, steps: [], backend });
    let setupResult = await applyMachineSetupEffectPlan({ plan: { ...unapproved, planDigest: 'b'.repeat(64) }, backend });
    const setup = async () => {
        const plan = await checkMachineSetupEffectPlan({ basis, steps: [], backend });
        setupResult = await applyMachineSetupEffectPlan({ plan, backend });
        expect(setupResult).toMatchObject({ status: 'applied' });
        await mkdir(input.adminDirectory, { recursive: true });
        await writeFile(join(input.stateDirectory, 'initial.json'), input.initialConfig);
    };
    let adminServer: Server | undefined, adminConfig: unknown, reads = 0;
    const serveAdmin = async (config: unknown) => {
        await mkdir(input.adminDirectory, { recursive: true });
        await writeFile(join(input.stateDirectory, 'initial.json'), input.initialConfig);
        adminConfig = config; reads = 0;
        if (adminServer) return { reads: () => reads };
        const server = createServer((request, response) => {
            expect(request.url).toBe('/config/');
            expect(request.method).toBe('GET');
            reads++;
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify(adminConfig));
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(join(input.adminDirectory, 'admin.sock'), resolve);
        });
        servers.push(server);
        adminServer = server;
        return { reads: () => reads };
    };
    const closeAdmin = async () => {
        if (!adminServer) return;
        const server = adminServer; adminServer = undefined;
        servers.splice(servers.indexOf(server), 1);
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    };
    return { input, commands, run, setup, serveAdmin, closeAdmin, options: () => ({ run, setupResult }), readContainer: () => container!, loseCreate: () => { loseCreateResponse = true; },
        exit: (code: number) => { container!.State.Running = false; exitCode = code; exited?.(); } };
}

it.skipIf(process.platform === 'win32')('does not report a started container ready before its live Caddy admin config is available', async () => {
    const f = await fixture(false, true, true); await f.setup();
    await mkdir(f.input.adminDirectory, { recursive: true });
    await writeFile(join(f.input.stateDirectory, 'initial.json'), f.input.initialConfig);
    let started!: () => void;
    const start = new Promise<void>(resolve => { started = resolve; });
    const controller = new AbortController();
    const result = ensureNativeCaddyContainer(f.input, { ...f.options(), run: async command => {
        const result = await f.run(command);
        if (command.args.includes('start')) started();
        return result;
    }, signal: controller.signal });
    try {
        await start;
        let settled = false;
        void result.then(() => { settled = true; }, () => { settled = true; });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(settled, 'Docker start is not Caddy admin readiness').toBe(false);
        await f.serveAdmin(JSON.parse(f.input.initialConfig));
        expect(await result).toMatchObject({ status: 'ready' });
        expect(f.commands.filter(command => command.args[3] === 'wait')).toHaveLength(1);
        const before = f.commands.length;
        expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
        expect(f.commands.slice(before).some(command => ['create', 'start', 'stop', 'rm', 'wait'].includes(command.args[3]!))).toBe(false);
    } finally { controller.abort(); await result.catch(() => {}); }
});

it.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)('waits for Caddy to grant socket access after binding during fresh startup', async () => {
    const f = await fixture(false, true, true); await f.setup();
    await f.serveAdmin(JSON.parse(f.input.initialConfig));
    const socket = join(f.input.adminDirectory, 'admin.sock');
    // Caddy 2.10.2 binds before chmod. Model that OS boundary window with
    // a real socket that exists but does not yet admit the daemon's request.
    await chmod(socket, 0o400);
    const controller = new AbortController();
    let waiting!: () => void;
    const wait = new Promise<void>(resolve => { waiting = resolve; });
    const result = ensureNativeCaddyContainer(f.input, { ...f.options(), signal: controller.signal, run: async command => {
        if (command.args.includes('wait')) waiting();
        return f.run(command);
    } });
    try {
        await wait;
        // Observe the real permission refusal before allowing Caddy's chmod.
        await expect(createNativeCaddyAdminExchange(socket)({ method: 'GET', path: '/config/' })).rejects.toMatchObject({ code: 'EACCES' });
        await new Promise<void>(resolve => setImmediate(resolve));
        await chmod(socket, 0o660);
        expect(await result).toMatchObject({ status: 'ready' });
        // Outside startup, a real access failure retains its typed cause.
        await chmod(socket, 0o400);
        expect(await observeNativeCaddyContainer({}, { run: f.run })).toMatchObject({
            status: 'unavailable', reason: 'required_fact_unavailable',
            details: { failure: { requiredFact: 'caddyAdminConfig', errorCode: 'EACCES' } },
        });
    } finally { controller.abort(); await result.catch(() => {}); }
});

it.skipIf(process.platform === 'win32').each(['cancelled', 'exited'] as const)('settles Caddy startup when the operation is %s', async outcome => {
    const f = await fixture(false, true, true); await f.setup();
    const controller = new AbortController();
    let started!: () => void;
    const start = new Promise<void>(resolve => { started = resolve; });
    const result = ensureNativeCaddyContainer(f.input, { ...f.options(), signal: controller.signal, run: async command => {
        const result = await f.run(command);
        if (command.args.includes('start')) started();
        return result;
    } });
    try {
        await start;
        if (outcome === 'cancelled') {
            controller.abort();
            await expect(result).rejects.toMatchObject({ name: 'AbortError' });
        } else {
            f.exit(1);
            expect(await result).toMatchObject({ status: 'unavailable', reason: 'native_effect_failed', details: {
                failure: { kind: 'native_effect_failed', requiredFact: 'caddyAdminConfig' },
            } });
        }
        expect(f.commands.some(command => command.args.includes('rm') || command.args.includes('stop'))).toBe(false);
    } finally { controller.abort(); await result.catch(() => {}); }
});

it.skipIf(process.platform === 'win32')('retains an observed container exit while the admin response is still pending', async () => {
    const f = await fixture(false, true, true); await f.setup();
    let requested!: () => void;
    const request = new Promise<void>(resolve => { requested = resolve; });
    const server = createServer(() => { requested(); });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(join(f.input.adminDirectory, 'admin.sock'), resolve); });
    servers.push(server);
    const controller = new AbortController();
    const result = ensureNativeCaddyContainer(f.input, { ...f.options(), signal: controller.signal });
    try {
        await request;
        f.exit(1);
        expect(await result).toMatchObject({ status: 'unavailable', reason: 'native_effect_failed', details: {
            failure: { kind: 'native_effect_failed', requiredFact: 'caddyAdminConfig', stepId: 'caddy-container-wait',
                nativeCommand: { command: 'docker', phase: 'wait', exitCode: 0 }, containerExitCode: 1 },
        } });
    } finally { controller.abort(); await result.catch(() => {}); }
});

it.skipIf(process.platform === 'win32')('starts and reuses Caddy with mounts and a socket accessible to the rootless engine owner', async () => {
    const f = await fixture(false);
    await f.setup();
    const username = userInfo().username;
    const profile = createNativeCaddySetupInput({ ...f.input, rootlessDaemonUsername: username, bindings: {} });
    expect(profile.stateDirectory).not.toBe(nativeCaddyProfile.stateDirectory);
    const steps = createCaddyContainerSetupSteps(profile);
    expect(steps).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'caddy-state-directory', owner: 'root', group: f.input.daemonGroup, mode: 0o750 }),
        expect.objectContaining({ id: 'caddy-initial-config', owner: 'root', group: f.input.daemonGroup, mode: 0o640 }),
        ...['data', 'config', 'logs', 'admin'].map(id =>
            expect.objectContaining({ id: `caddy-${id}-directory`, owner: username, group: f.input.daemonGroup, mode: 0o700 })),
    ]));
    expect(profile.adminDirectory).toBe(join(profile.stateDirectory, 'admin'));
    expect(steps.some(step => step.id === 'caddy-admin-boot-directory')).toBe(false);

    const input = { ...profile, ...f.input };
    const run = async (command: MachineSetupNativeCommand) => {
        if (command.args.includes('create') && command.args[command.args.indexOf('--user') + 1] !== '0:0')
            return { code: 1, stdout: '', stderr: 'expected rootless Docker to map both IDs to the engine owner' };
        return f.run(command);
    };
    expect(await ensureNativeCaddyContainer(input, { ...f.options(), run })).toMatchObject({ status: 'ready' });
    expect(await ensureNativeCaddyContainer(input, { ...f.options(), run })).toMatchObject({ status: 'ready' });
    expect(f.commands.filter(command => command.args.includes('create'))).toHaveLength(1);
});

it.skipIf(process.platform === 'win32').each([
    ['invalid mount config for type "bind": bind source path does not exist: /private-native-output', 'ENOENT'],
    ['invalid mount config for type "bind": stat /private-native-output: permission denied', 'EACCES'],
    ['Conflict. The container name "/private-native-output" is already in use by container "opaque".', 'EEXIST'],
])('preserves a safe Caddy create cause for %s', async (nativeMessage, errorCode) => {
    const f = await fixture(false);
    await f.setup();
    const result = await ensureNativeCaddyContainer(f.input, { ...f.options(), run: async command =>
        command.args.includes('create')
            ? { code: 1, stdout: 'private-native-output', stderr: `Error response from daemon: ${nativeMessage}` }
            : f.run(command),
    });
    expect(result).toMatchObject({ status: 'unavailable', reason: 'native_effect_failed', details: {
        failure: { stepId: 'caddy-container-create', nativeCommand: { phase: 'create', exitCode: 1 }, errorCode },
    } });
    expect(JSON.stringify(result)).not.toContain('private-native-output');
});

it.skipIf(process.platform === 'win32')('preserves the failing native Caddy start and safe Docker container cause without copying output', async () => {
    const f = await fixture(false); await f.setup();
    const secret = 'never-copy-native-output';
    const result = await ensureNativeCaddyContainer(f.input, { ...f.options(), run: async command => {
        if (command.args.includes('start')) return { code: 1, stdout: secret, stderr: `${secret}: port is already allocated` };
        if (command.args.includes('{{json .State}}')) return ok(JSON.stringify({ ExitCode: 128,
            Error: `failed to set up container networking: Bind for 0.0.0.0:80 failed: port is already allocated ${secret}` }));
        return f.run(command);
    } });
    expect(result).toMatchObject({ status: 'unavailable', reason: 'native_effect_failed', details: {
        failure: { kind: 'native_effect_failed', requiredFact: 'caddyAdminConfig', stepId: 'caddy-container-start',
            nativeCommand: { command: 'docker', phase: 'start', exitCode: 1 }, containerExitCode: 128,
            containerError: 'port_in_use', port: 80 },
    } });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(f.commands.some(command => command.args.includes('rm') || command.args.includes('stop'))).toBe(false);
});

it.skipIf(process.platform === 'win32')('names the unavailable live admin config without claiming container rollback', async () => {
    const f = await fixture(false, true); await f.setup();
    const input = { ...f.input, publicBindings: [{ requirementId: 'https', exposure: 'public' as const,
        hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443, protocol: 'tcp' as const }] };
    await ensureNativeCaddyContainer(input, f.options());
    await f.closeAdmin();
    await mkdir(f.input.adminDirectory, { recursive: true });
    await writeFile(join(f.input.stateDirectory, 'initial.json'), f.input.initialConfig);
    expect(await observeNativeCaddyContainer({ dockerHost: f.input.dockerHost }, { run: f.run })).toMatchObject({
        status: 'unavailable', reason: 'required_fact_unavailable', details: {
            requiredFact: 'caddyAdminConfig',
            failure: { requiredFact: 'caddyAdminConfig', errorCode: 'ENOENT' },
            remedy: expect.stringContaining('caddyAdminConfig'),
        },
    });
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({
        status: 'unavailable', reason: 'required_fact_unavailable', details: {
            requiredFact: 'caddyAdminConfig',
            failure: { requiredFact: 'caddyAdminConfig', errorCode: 'ENOENT' },
            remedy: expect.stringContaining('caddyAdminConfig'),
        },
    });
    expect(f.readContainer().State.Running).toBe(true);
    expect(f.commands.some(command => command.args.includes('rm') || command.args.includes('stop'))).toBe(false);
});

it.skipIf(process.platform === 'win32')('observes current owned Caddy listeners through its real mounted Unix admin socket, never desired config', async () => {
    const f = await fixture(true, true); await f.setup();
    const input = { ...f.input, publicBindings: [{ requirementId: 'https', exposure: 'public' as const,
        hostAddress: '203.0.113.7', hostPort: 8443, containerPort: 443, protocol: 'tcp' as const }] };
    await ensureNativeCaddyContainer(input, f.options());
    const admin = await f.serveAdmin({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers: {
        local: { listen: [':9381'], automatic_https: { disable: true }, routes: [] },
        edge: { listen: [':443'], tls_connection_policies: [{}], routes: [] },
    } } } });
    const before = f.commands.length;
    const observation = await observeNativeCaddyContainer(input, { run: f.run });
    expect(observation).toEqual({ status: 'ready',
        containerId: 'owned-container-id', containerName: input.containerName,
        adminSocketPath: join(input.adminDirectory, 'admin.sock'), networkNames: ['routed-a', 'routed-b'],
        servers: [
            { serverId: 'local', listen: [':9381'], tls: false, automaticHttpsDisabled: true,
                endpoints: [{ hostAddress: '100.70.80.90', hostPort: 9381, containerPort: 9381 }] },
            { serverId: 'edge', listen: [':443'], tls: true, automaticHttpsDisabled: false,
                endpoints: [{ hostAddress: '203.0.113.7', hostPort: 8443, containerPort: 443 }] },
        ],
        containerOrigins: [{ serverId: 'local', networkName: 'routed-a', service: 'http://172.18.0.2:9381' }],
    });
    expect(DeploymentDomainMachineTopologyV1Schema.parse({ machineId: 'machine', installationId: 'installation',
        dockerEngineId: 'engine', privateNetworks: [], replicas: [], caddy: observation }).caddy.containerOrigins)
        .toEqual([{ serverId: 'local', networkName: 'routed-a', service: 'http://172.18.0.2:9381' }]);
    expect(admin.reads()).toBe(1);
    expect(await inspectCaddyFromCatalog(f.run, input.dockerHost)).toEqual({ kind: 'confirmed', facts: {
        state: 'ready', ingress: { https: { hostname: 'custom', ports: [8443], paths: true } },
    } });
    expect(admin.reads()).toBe(2);
    expect(f.commands.slice(before).every(command => command.args[3] === 'ls' || command.args[3] === 'inspect')).toBe(true);
});

it('creates the owned telemetry routed network once before Caddy joins it', async () => {
    // Docker refuses network-scoped aliases on the default bridge, so the
    // collector relay needs a user-defined network that Caddy also joins.
    const f = await fixture(false); await f.setup();
    const input = { ...f.input, routedNetworks: [nativeCaddyTelemetryNetwork] };
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    const creates = f.commands.map(command => command.args).filter(args => args.includes('network') && args.includes('create'));
    expect(creates).toHaveLength(1);
    expect(creates[0]).toEqual(expect.arrayContaining(['--driver', 'bridge', nativeCaddyTelemetryNetwork]));
    expect(f.readContainer().HostConfig.NetworkMode).toBe(nativeCaddyTelemetryNetwork);
});

it.skipIf(process.platform === 'win32')('reports only plain listeners reachable through the actual primary container network, including IPv6', async () => {
    const f = await fixture(false, true); await f.setup();
    // Default bridge has no container-name DNS contract. Its observed address
    // still supplies the local connector endpoint without a host publication.
    await ensureNativeCaddyContainer({ ...f.input, routedNetworks: ['bridge', 'other'] }, f.options());
    const admin = await f.serveAdmin({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers: {
        plain: { listen: [':9381', 'tcp/0.0.0.0:9381', '[fd00:18::2]:9382', 'tcp6/[::]:9383',
            '172.19.0.2:9384', '127.0.0.1:9385', 'udp/:9386', 'unix//run/app.sock'], automatic_https: { disable: true } },
        tls: { listen: [':443'], automatic_https: { disable: true }, tls_connection_policies: [{}] },
        automatic: { listen: [':9443'] },
    } } } });
    const before = f.commands.length;
    const observation = await observeNativeCaddyContainer(f.input, { run: f.run });
    const topology = DeploymentDomainMachineTopologyV1Schema.parse({ machineId: 'machine', installationId: 'installation',
        dockerEngineId: 'engine', privateNetworks: [], replicas: [], caddy: observation });
    expect(topology.caddy.containerOrigins).toEqual([
        { serverId: 'plain', networkName: 'bridge', service: 'http://172.18.0.2:9381' },
        { serverId: 'plain', networkName: 'bridge', service: 'http://[fd00:18::2]:9382' },
        { serverId: 'plain', networkName: 'bridge', service: 'http://[fd00:18::2]:9383' },
    ]);
    expect(topology.caddy.servers.every(server => server.endpoints.length === 0)).toBe(true);
    expect(admin.reads()).toBe(1);
    expect(f.commands.slice(before).map(command => command.args[2])).toEqual(['container', 'container']);
    f.readContainer().HostConfig.NetworkMode = 'unobserved';
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toMatchObject({ status: 'ready', containerOrigins: [] });
});

it('assembles bindings from exact admitted exposures and the selected observed private network', async () => {
    const f = await fixture();
    const exposure = f.input.privateBinding!.exposure;
    const network = { provider: { kind: 'builtin' as const, id: 'tailscale' }, networkIdentity: 'tailnet-a', displayName: null,
        dnsName: null, addresses: ['100.70.80.90'], interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null, state: 'ready' as const };
    const publicBinding = { requirementId: 'https', exposure: 'public' as const,
        hostAddress: '203.0.113.7', hostPort: 443, containerPort: 443, protocol: 'tcp' as const };
    expect(createNativeCaddyBindings({ originPort: f.input.originPort, exposures: [exposure, publicBinding], privateNetworks: [network] }))
        .toEqual({ status: 'ready', privateBinding: f.input.privateBinding, publicBindings: [publicBinding] });
    expect(createNativeCaddyBindings({ originPort: f.input.originPort, exposures: [exposure], privateNetworks: [{ ...network, networkIdentity: 'other' }] }))
        .toEqual({ status: 'unavailable', reason: 'private_scope_unenforceable' });
});

function existingCaddyBindingsFixture() {
    const network = { provider: { kind: 'builtin' as const, id: 'tailscale' }, networkIdentity: 'tailnet-a', displayName: null,
        dnsName: null, addresses: ['100.70.80.90'], interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null, state: 'ready' as const };
    const ports: Record<string, Array<{ HostIp: string; HostPort: string }>> = {
        '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }],
        '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }, { HostIp: '::', HostPort: '443' }],
        '8080/tcp': [{ HostIp: network.addresses[0]!, HostPort: '18080' }],
    };
    // Docker is the boundary. Configured publications remain present while
    // stopped, when NetworkSettings.Ports and Caddy's admin API are absent.
    const container = { Id: 'owned-caddy-id', Name: '/happier-caddy',
        Config: { Image: nativeCaddyImage, Cmd: ['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json'],
            Labels: { 'dev.happier.machine-setup.recipe': 'caddy@1' } },
        HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Mounts: [], Binds: null, PortBindings: ports },
        State: { Running: false }, NetworkSettings: { Networks: {}, Ports: null } };
    const commands: MachineSetupNativeCommand[] = [];
    const run = async (command: MachineSetupNativeCommand) => {
        commands.push(command);
        const args = command.args.slice(2);
        expect(command.executable).toBe('docker');
        expect(command.args.slice(0, 2)).toEqual(['--host', 'unix:///selected-docker.sock']);
        if (args[0] === 'container' && args[1] === 'ls') return ok(JSON.stringify(container.Id));
        if (args[0] === 'container' && args[1] === 'inspect') return ok(JSON.stringify([container]));
        throw new Error('Binding observation must not mutate Docker');
    };
    return { network, container, commands, run, input: { dockerHost: 'unix:///selected-docker.sock', privateNetworks: [network] } };
}

it.each([false, true])('reviews every configured Caddy permit without requiring live admin or listeners (running=%s)', async running => {
    const f = existingCaddyBindingsFixture();
    f.container.State.Running = running;
    const result = await observeNativeCaddyFirewallBindings(f.input, { run: f.run });
    expect(result).toEqual({ status: 'ready', bindings: {
        publicBindings: [
            { requirementId: nativeCaddyProfile.publicPortRequirements[0].id, exposure: 'public', protocol: 'tcp', containerPort: 80, hostPort: 80, hostAddress: '0.0.0.0' },
            { requirementId: nativeCaddyProfile.publicPortRequirements[1].id, exposure: 'public', protocol: 'tcp', containerPort: 443, hostPort: 443, hostAddress: '0.0.0.0' },
            { requirementId: nativeCaddyProfile.publicPortRequirements[1].id, exposure: 'public', protocol: 'tcp', containerPort: 443, hostPort: 443, hostAddress: '::' },
        ],
        privateBinding: { exposure: { requirementId: nativeCaddyProfile.portRequirement.id, exposure: 'privateNetwork', protocol: 'tcp',
            containerPort: 8080, hostPort: 18080, hostAddress: '100.70.80.90', providerId: 'tailscale', networkIdentity: 'tailnet-a' },
            interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'] },
    } });
    // One inventory and one inspect supply the whole set, with no per-binding
    // process or admin read and no start/retry operation.
    expect(f.commands).toHaveLength(2);
});

it('reviews a host without Docker as having no Caddy publications', async () => {
    const config = await mkdtemp(join(tmpdir(), 'caddy-no-docker-')); roots.push(config);
    vi.stubEnv('DOCKER_CONFIG', config);
    vi.stubEnv('DOCKER_HOST', '');
    vi.stubEnv('DOCKER_CONTEXT', '');
    expect(await observeNativeCaddyFirewallBindings({ privateNetworks: [] }, { run: async command => {
        if (command.executable === 'which') return { code: 1, stdout: '', stderr: '' };
        return { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
    } })).toEqual({ status: 'ready', bindings: { publicBindings: [] } });
});

it.each([
    { dockerHost: 'ssh://selected-engine', serverPresent: false },
    { dockerHost: undefined, serverPresent: true },
])('does not infer Docker absence for a selected engine or an installed server: %j', async ({ dockerHost, serverPresent }) => {
    expect(await observeNativeCaddyFirewallBindings({ dockerHost, privateNetworks: [] }, { run: async command => {
        if (command.executable === 'which') return serverPresent ? ok('/usr/bin/dockerd') : { code: 1, stdout: '', stderr: '' };
        return { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
    } })).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
});

it.each(['host', 'context', 'saved-context', 'invalid-config', 'presence-unavailable'] as const)(
    'preserves unavailable Caddy facts when local Docker absence is not established: %s', async selection => {
        const config = await mkdtemp(join(tmpdir(), 'caddy-docker-selection-')); roots.push(config);
        vi.stubEnv('DOCKER_CONFIG', config);
        vi.stubEnv('DOCKER_HOST', selection === 'host' ? 'ssh://selected-engine' : '');
        vi.stubEnv('DOCKER_CONTEXT', selection === 'context' ? 'selected-engine' : '');
        if (selection === 'saved-context') await writeFile(join(config, 'config.json'), JSON.stringify({ currentContext: 'selected-engine' }));
        if (selection === 'invalid-config') await writeFile(join(config, 'config.json'), '{');
        expect(await observeNativeCaddyFirewallBindings({ privateNetworks: [] }, { run: async command => {
            if (command.executable === 'which') return { code: selection === 'presence-unavailable' ? 2 : 1, stdout: '', stderr: '' };
            return { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
        } })).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
    });

it('returns empty Caddy permits only after a successful empty owned-container inventory', async () => {
    expect(await observeNativeCaddyFirewallBindings({ privateNetworks: [] }, { run: async command => {
        expect(command.args.slice(0, 2)).toEqual(['container', 'ls']);
        return ok();
    } })).toEqual({ status: 'ready', bindings: { publicBindings: [] } });
    expect(await observeNativeCaddyFirewallBindings({ privateNetworks: [] }, { run: async () => ({ code: 1, stdout: '', stderr: 'unavailable' }) }))
        .toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
});

it('reviews public-only Caddy publications without requiring a private network', async () => {
    const f = existingCaddyBindingsFixture();
    delete f.container.HostConfig.PortBindings['8080/tcp'];
    expect(await observeNativeCaddyFirewallBindings({ ...f.input, privateNetworks: [] }, { run: f.run }))
        .toMatchObject({ status: 'ready', bindings: { publicBindings: [
            { hostAddress: '0.0.0.0', hostPort: 80 }, { hostAddress: '0.0.0.0', hostPort: 443 }, { hostAddress: '::', hostPort: 443 },
        ] } });
});

it.each(['missing', 'unknown', 'ambiguous', 'unscoped'] as const)('refuses %s private scope instead of dropping or broadening a configured Caddy permit', async scope => {
    const f = existingCaddyBindingsFixture();
    const privateNetworks = scope === 'missing' ? [] : scope === 'unknown' ? [{ ...f.network, state: 'unknown' as const }]
        : scope === 'ambiguous' ? [f.network, { ...f.network, networkIdentity: 'tailnet-b' }]
            : [{ ...f.network, sourceRanges: [] }];
    expect(await observeNativeCaddyFirewallBindings({ ...f.input, privateNetworks }, { run: f.run }))
        .toMatchObject({ status: 'unavailable', reason: 'private_scope_unenforceable' });
});

it.each(['foreign', 'unknownPublication', 'malformedPublication', 'missingPublications'] as const)('refuses %s Caddy configuration without claiming an empty permit set', async failure => {
    const f = existingCaddyBindingsFixture();
    if (failure === 'foreign') f.container.Config.Labels = { 'dev.happier.machine-setup.recipe': 'another@1' };
    if (failure === 'unknownPublication') f.container.HostConfig.PortBindings['9000/udp'] = [{ HostIp: '0.0.0.0', HostPort: '9000' }];
    if (failure === 'malformedPublication') f.container.HostConfig.PortBindings['443/tcp'] = [{ HostIp: 'invalid', HostPort: '443' }];
    if (failure === 'missingPublications') Reflect.deleteProperty(f.container.HostConfig, 'PortBindings');
    expect(await observeNativeCaddyFirewallBindings(f.input, { run: f.run })).toMatchObject({ status: 'unavailable',
        reason: failure === 'foreign' ? 'foreign_effect_conflict' : 'required_fact_unavailable' });
});

it.skipIf(process.platform === 'win32')('does not project a Docker-published port through a loopback-only Caddy listener', async () => {
    const f = await fixture(true, true); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    await f.serveAdmin({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers: {
        local: { listen: ['127.0.0.1:9381'], automatic_https: { disable: true } },
    } } } });
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toMatchObject({ status: 'ready',
        servers: [{ serverId: 'local', endpoints: [] }] });
});

it.skipIf(process.platform === 'win32')('reports private origins only for ready admitted network addresses and keeps Tunnel origins unpublished', async () => {
    const f = await fixture(true, true); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    await f.serveAdmin({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers: {
        local: { listen: [':9381'], automatic_https: { disable: true } },
    } } } });
    const network = { provider: { kind: 'builtin' as const, id: 'tailscale' }, networkIdentity: 'tailnet-a', displayName: null,
        dnsName: null, addresses: ['100.70.80.90'], interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null, state: 'ready' as const };
    expect(await observeNativeCaddyContainer({ ...f.input, privateNetworks: [network] }, { run: f.run })).toMatchObject({ status: 'ready',
        privateOrigins: [{ serverId: 'local', endpoint: '100.70.80.90:9381', network }] });
    expect(await observeNativeCaddyContainer({ ...f.input, privateNetworks: [{ ...network, addresses: ['100.70.80.91'] }] }, { run: f.run }))
        .toMatchObject({ status: 'ready', privateOrigins: [] });
    expect(await observeNativeCaddyContainer({ ...f.input, privateNetworks: [{ ...network, networkIdentity: 'unreviewed-tailnet' }] }, { run: f.run }))
        .toMatchObject({ status: 'ready', privateOrigins: [] });
    f.readContainer().NetworkSettings.Ports = { '9381/tcp': [{ HostIp: '100.70.80.91', HostPort: '9381' }] };
    expect(await observeNativeCaddyContainer({ ...f.input, privateNetworks: [{ ...network, addresses: [...network.addresses, '100.70.80.91'] }] }, { run: f.run }))
        .toMatchObject({ status: 'ready', privateOrigins: [] });
    f.readContainer().NetworkSettings.Ports = {};
    expect(await observeNativeCaddyContainer({ ...f.input, privateNetworks: [network] }, { run: f.run }))
        .toMatchObject({ status: 'ready', servers: [{ serverId: 'local', endpoints: [] }], privateOrigins: [] });
    expect(createNativeCaddyBindings({ originPort: f.input.originPort, exposures: [], privateNetworks: [] }))
        .toEqual({ status: 'ready', publicBindings: [] });
});

it.skipIf(process.platform === 'win32')('does not classify a public HTTP listener on a private address as the admitted private origin', async () => {
    const f = await fixture(true, true); await f.setup();
    const input = { ...f.input, publicBindings: [{ requirementId: 'http', exposure: 'public' as const,
        hostAddress: '100.70.80.90', hostPort: 80, containerPort: 80, protocol: 'tcp' as const }] };
    await ensureNativeCaddyContainer(input, f.options());
    await f.serveAdmin({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers: {
        local: { listen: [':9381'], automatic_https: { disable: true } },
        public_http: { listen: [':80'], automatic_https: { disable: true } },
    } } } });
    const network = { provider: { kind: 'builtin' as const, id: 'tailscale' }, networkIdentity: 'tailnet-a', displayName: null,
        dnsName: null, addresses: ['100.70.80.90'], interfaceName: 'tailscale0', sourceRanges: ['100.64.0.0/10'], magicDnsEnabled: null, state: 'ready' as const };
    expect(await observeNativeCaddyContainer({ ...input, privateNetworks: [network] }, { run: f.run })).toMatchObject({ status: 'ready',
        privateOrigins: [{ serverId: 'local', endpoint: '100.70.80.90:9381', network }] });
    expect(await observeNativeCaddyContainer({ dockerHost: input.dockerHost, containerName: input.containerName, privateNetworks: [network] }, { run: f.run }))
        .toMatchObject({ status: 'ready', privateOrigins: [] });
});

it('distinguishes absent, stopped, foreign and unreadable native containers without setup or start', async () => {
    const f = await fixture();
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toEqual({ status: 'needs_setup' });
    expect(await inspectCaddyFromCatalog(f.run, f.input.dockerHost)).toEqual({ kind: 'unknown', code: 'needs_setup' });
    await f.setup(); await ensureNativeCaddyContainer(f.input, f.options());
    const before = f.commands.length;
    f.readContainer().State.Running = false;
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toEqual({ status: 'stopped', containerId: 'owned-container-id' });
    expect(await inspectCaddyFromCatalog(f.run, f.input.dockerHost)).toEqual({ kind: 'confirmed', facts: { state: 'stopped' } });
    f.readContainer().Config.Labels = {};
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toEqual({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    expect(await inspectCaddyFromCatalog(f.run, f.input.dockerHost)).toEqual({ kind: 'unknown', code: 'foreign_effect_conflict' });
    expect(await inspectCaddyFromCatalog(async () => ({ code: 1, stdout: '', stderr: 'denied' }), f.input.dockerHost))
        .toEqual({ kind: 'unknown', code: 'required_fact_unavailable' });
    expect(await observeNativeCaddyContainer(f.input, { run: async () => ({ code: 1, stdout: '', stderr: 'denied' }) }))
        .toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable', details: {
            failure: { requiredFact: 'caddyContainer' },
        } });
    expect(f.commands.slice(before).every(command => command.args[3] === 'ls' || command.args[3] === 'inspect')).toBe(true);
});

it.skipIf(process.platform === 'win32')('refuses an unreachable or changed admin socket without treating the mounted seed as live evidence', async () => {
    const f = await fixture(true, true); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    await f.closeAdmin();
    await writeFile(join(f.input.stateDirectory, 'initial.json'), f.input.initialConfig);
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable',
        details: { failure: { requiredFact: 'caddyAdminConfig', errorCode: 'ENOENT' } } });
    await f.serveAdmin({ admin: { listen: 'localhost:2019' }, apps: { http: { servers: {
        local: { listen: [':9381'], automatic_https: { disable: true } },
    } } } });
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable',
        details: { failure: { requiredFact: 'caddyAdminConfig' } } });
});

it.skipIf(process.platform === 'win32')('discovers the actual owned Caddy name in the selected Docker context without inventing a host URI', async () => {
    const f = await fixture(false, true); await f.setup();
    await ensureNativeCaddyContainer({ ...f.input, containerName: 'configured-by-person' }, f.options());
    await f.serveAdmin({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers: {
        local: { listen: [':9381'], automatic_https: { disable: true } },
    } } } });
    const before = f.commands.length;
    expect(await observeNativeCaddyContainer({}, { run: f.run })).toMatchObject({ status: 'ready', containerName: 'configured-by-person' });
    // A running private HTTP origin is not an observed HTTPS ingress capability.
    expect(await inspectCaddyFromCatalog(f.run)).toEqual({ kind: 'unknown', code: 'required_fact_unavailable' });
    expect(f.commands[before]!.args).toEqual(['container', 'ls', '--all', '--no-trunc', '--filter',
        'label=dev.happier.machine-setup.recipe=caddy@1', '--format', '{{json .ID}}']);
    expect(f.commands[before + 1]!.args).toEqual(['container', 'inspect', '--', 'owned-container-id']);
});

it('releases exact retired network IDs while preserving shared Caddy and sibling attachments', async () => {
    const f = await fixture(); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    const retained = f.readContainer();
    retained.NetworkSettings.Networks = { app: { NetworkID: 'retired-network' }, sibling: { NetworkID: 'sibling-network' } };
    const config = structuredClone(retained.Config);
    expect(await disconnectNativeCaddyNetworks({ dockerHost: f.input.dockerHost,
        networkIds: ['retired-network', 'sibling', 'already-absent'] }, { run: f.run })).toEqual({ status: 'ready' });
    expect(f.readContainer()).toBe(retained);
    expect(retained.State.Running).toBe(true);
    expect(retained.Config).toEqual(config);
    expect(retained.NetworkSettings.Networks).toEqual({ sibling: { NetworkID: 'sibling-network' } });
    expect(await disconnectNativeCaddyNetworks({ dockerHost: f.input.dockerHost,
        networkIds: ['retired-network'] }, { run: f.run })).toEqual({ status: 'ready' });
});

it.each(['routed-a', 'primary-network'] as const)('keeps Caddy restartable when its primary network is retired by name or ID: %s', async primary => {
    const f = await fixture(); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    const retained = f.readContainer();
    retained.HostConfig.NetworkMode = primary;
    retained.NetworkSettings.Networks = {
        'routed-a': { NetworkID: 'primary-network' },
        retired: { NetworkID: 'retired-network' },
        successor: { NetworkID: 'successor-network' },
    };
    expect(await disconnectNativeCaddyNetworks({ networkIds: ['primary-network', 'retired-network'], onlyUnused: true }, {
        // Docker's all-state holder list is the external process boundary.
        run: command => command.args[0] === 'ps' ? Promise.resolve(ok(retained.Id)) : f.run(command),
    })).toEqual({ status: 'ready' });
    expect(retained.State.Running).toBe(true);
    expect(retained.NetworkSettings.Networks).toEqual({
        'routed-a': { NetworkID: 'primary-network' }, successor: { NetworkID: 'successor-network' },
    });
    expect(await observeNativeCaddyRetainedNetwork({ networkId: 'primary-network' }, {
        run: command => command.args[0] === 'ps' ? Promise.resolve(ok(retained.Id)) : f.run(command),
    })).toBe('retained');
    expect(await observeNativeCaddyRetainedNetwork({ networkId: 'primary-network' }, {
        run: command => command.args[0] === 'ps'
            ? Promise.resolve(ok([retained.Id, ...(command.args.includes('--all') ? ['stopped-successor'] : [])].join('\n'))) : f.run(command),
    })).toBe('retained');
    expect(await observeNativeCaddyRetainedNetwork({ networkId: 'successor-network' }, {
        run: command => command.args[0] === 'ps' ? Promise.resolve(ok(retained.Id)) : f.run(command),
    })).toBe('needed');
});

it('preserves Caddy on a network still used by another generation', async () => {
    const f = await fixture(); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    const retained = f.readContainer();
    retained.NetworkSettings.Networks = { retired: { NetworkID: 'retired-network' }, shared: { NetworkID: 'shared-network' } };
    expect(await disconnectNativeCaddyNetworks({ networkIds: ['retired-network', 'shared-network'], onlyUnused: true }, {
        run: command => command.args[0] === 'ps'
            ? Promise.resolve({ code: 0, stderr: '', stdout: [retained.Id,
                ...(command.args.includes('--all') && command.args.includes('network=shared-network') ? ['stopped-successor'] : [])].join('\n') }) : f.run(command),
    })).toEqual({ status: 'ready' });
    expect(retained.NetworkSettings.Networks).toEqual({ shared: { NetworkID: 'shared-network' } });
});

it.each(['foreign-container', 'disconnect-denied'] as const)('retains attachments when Caddy release is refused: %s', async refusal => {
    const f = await fixture(); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    const retained = f.readContainer();
    retained.NetworkSettings.Networks = { app: { NetworkID: 'retired-network' } };
    if (refusal === 'foreign-container') retained.Config.Labels = {};
    expect(await disconnectNativeCaddyNetworks({ dockerHost: f.input.dockerHost, networkIds: ['retired-network'] }, {
        run: command => command.args.includes('disconnect')
            ? Promise.resolve({ code: 1, stdout: '', stderr: 'private-docker-output' }) : f.run(command),
    })).toEqual({ status: 'unavailable', reason: refusal === 'foreign-container' ? 'foreign_effect_conflict' : 'native_effect_failed' });
    expect(f.readContainer()).toBe(retained);
    expect(retained.State.Running).toBe(true);
    expect(retained.NetworkSettings.Networks).toEqual({ app: { NetworkID: 'retired-network' } });
});

it('connects only missing observed Caddy networks through the same native writer as setup', async () => {
    const f = await fixture(); await f.setup();
    await ensureNativeCaddyContainer(f.input, f.options());
    const before = f.commands.length;
    expect(await connectNativeCaddyNetworks({ dockerHost: f.input.dockerHost, containerId: f.readContainer().Id,
        observedNetworkNames: Object.keys(f.readContainer().NetworkSettings.Networks), networkNames: ['routed-a', 'candidate-network', 'candidate-network'] },
    { run: f.run })).toEqual({ status: 'ready' });
    expect(Object.keys(f.readContainer().NetworkSettings.Networks)).toEqual(['routed-a', 'routed-b', 'candidate-network']);
    expect(f.commands.slice(before).map(command => command.args.slice(2))).toEqual([['network', 'connect', 'candidate-network', 'owned-container-id']]);
    expect(await connectNativeCaddyNetworks({ dockerHost: f.input.dockerHost, containerId: f.readContainer().Id,
        observedNetworkNames: [], networkNames: ['candidate-network'] }, { run: async () => ({ code: 1, stdout: '', stderr: 'denied' }) }))
        .toMatchObject({ status: 'unavailable', reason: 'native_effect_failed', details: { failure: {
            stepId: 'caddy-container-network-connect', nativeCommand: { command: 'docker', phase: 'network-connect', exitCode: 1 },
        } } });
});

it('consumes the setup owner result and preserves the owned running container and autosave on another admission', async () => {
    const f = await fixture();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toEqual({ status: 'needs_setup' });
    expect(f.commands.some(command => command.executable === 'docker')).toBe(false);
    await f.setup();
    const autosave = join(f.input.stateDirectory, 'config', 'caddy', 'autosave.json');
    await writeFile(autosave, '{"retainedDomain":"other-app.example"}');
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toEqual({ status: 'ready', containerId: 'owned-container-id' });
    const original = f.readContainer();
    expect(original.Config.Cmd).toEqual(['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json']);
    expect(original.HostConfig.RestartPolicy.Name).toBe('unless-stopped');
    expect(original.HostConfig.Mounts.map(m => m.Target)).toEqual(['/data', '/config', '/var/log/happier-caddy', '/run/happier-caddy', '/etc/caddy/happier.json']);
    expect(original.HostConfig.PortBindings).toEqual({ '9381/tcp': [{ HostIp: '100.70.80.90', HostPort: '9381' }] });
    expect(Object.keys(original.NetworkSettings.Networks)).toEqual(['routed-a', 'routed-b']);
    // A draining incumbent's attachment belongs to P41, so another admission
    // must not disconnect it or rewrite the resumed config.
    original.NetworkSettings.Networks['incumbent-draining'] = {};
    const previous = f.commands.length;
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toEqual({ status: 'ready', containerId: original.Id });
    expect(f.readContainer()).toBe(original);
    expect(await readFile(autosave, 'utf8')).toBe('{"retainedDomain":"other-app.example"}');
    expect(f.commands.slice(previous).every(command => command.args[3] === 'ls' || command.args[3] === 'inspect')).toBe(true);
    expect(readCaddyContainerFirewallExposures(f.input)).toEqual([f.input.privateBinding!.exposure]);
});

it.each(['detached', 'attached', 'healthy-new-route'] as const)('reconciles running Caddy after Environment network retirement: %s', async scenario => {
    const f = await fixture(false); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    const retained = f.readContainer();
    if (scenario !== 'healthy-new-route') retained.HostConfig.NetworkMode = 'retired_default';
    if (scenario === 'detached') retained.NetworkSettings.Networks = {};
    const input = { ...f.input, routedNetworks: scenario === 'attached' ? f.input.routedNetworks : ['new-route'] };
    const autosave = join(input.stateDirectory, 'config', 'caddy', 'autosave.json');
    await writeFile(autosave, '{"retainedDomain":"sibling.example"}');
    const options = { ...f.options(), run: async (command: MachineSetupNativeCommand) => {
        const args = command.args.slice(2);
        if (args[0] === 'network' && args[1] === 'ls') return ok('id-a routed-a\nid-b routed-b\nid-new new-route\n');
        // Docker cannot attach a running container whose primary network vanished.
        if (args[0] === 'network' && args[1] === 'connect' && f.readContainer() === retained && scenario !== 'healthy-new-route') {
            return { code: 1, stdout: '', stderr: 'network retired_default not found' };
        }
        return f.run(command);
    } };
    expect(await ensureNativeCaddyContainer(input, { ...options, run: command =>
        command.args[2] === 'network' && command.args[3] === 'ls'
            ? Promise.resolve({ code: 1, stdout: '', stderr: 'inventory unavailable' }) : options.run(command),
    })).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
    expect(f.readContainer()).toBe(retained);
    expect(retained.State.Running).toBe(true);
    expect(await ensureNativeCaddyContainer(input, options)).toMatchObject({ status: 'ready' });
    expect(f.readContainer() === retained).toBe(scenario === 'healthy-new-route');
    expect(f.readContainer().State.Running).toBe(true);
    expect(f.readContainer().HostConfig.Mounts).toEqual(retained.HostConfig.Mounts);
    expect(f.readContainer().HostConfig.PortBindings).toEqual(retained.HostConfig.PortBindings);
    expect(Object.keys(f.readContainer().NetworkSettings.Networks)).toEqual(expect.arrayContaining([...input.routedNetworks]));
    expect(await readFile(autosave, 'utf8')).toBe('{"retainedDomain":"sibling.example"}');
});

it.each([false, true].flatMap(publicIngress => [
    undefined,
    // REPLAY-132-CLI/caddy-before.txt: the previous start predates network deletion.
    'failed to set up container networking: driver failed programming external connectivity on endpoint happier-caddy (aad8cd7824811c59d428b47464c215ea8940f892a37cbf734187e52614b60e4b): failed to bind host port 0.0.0.0:443/tcp: address already in use',
].map(error => ({ publicIngress, error }))))('reconciles an owned Caddy whose primary network was deleted despite absent or stale startup errors, preserving durable state and attachments (public=$publicIngress, error=$error)', async ({ publicIngress, error }) => {
    const f = await fixture(false); await f.setup();
    const input = { ...f.input, ...(publicIngress ? { publicBindings: [{ requirementId: 'https', exposure: 'public' as const,
        hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443, protocol: 'tcp' as const }] } : {}) };
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    await f.closeAdmin();
    const retained = f.readContainer();
    retained.HostConfig.NetworkMode = 'deleted-app_default';
    retained.NetworkSettings.Networks['deleted-app_default'] = { NetworkID: 'deleted-network-id' };
    retained.NetworkSettings.Networks['incumbent-draining'] = {};
    retained.State = { Running: false, Status: 'created', ExitCode: 128,
        Error: error };
    const autosave = join(input.stateDirectory, 'config', 'caddy', 'autosave.json');
    const saved = '{"retainedDomain":"other-app.example"}';
    await writeFile(autosave, saved);
    const options = { ...f.options(), run: async (command: MachineSetupNativeCommand) => {
        const args = command.args.slice(2);
        if (args[0] === 'network' && args[1] === 'ls') return ok('network-a routed-a\nnetwork-b routed-b\nnetwork-draining incumbent-draining\n');
        if (args[0] === 'container' && args[1] === 'start' && f.readContainer() === retained) {
            return { code: 1, stdout: '', stderr: 'Error response from daemon: failed to set up container networking: could not find a network matching network mode deleted-app_default: network deleted-app_default not found' };
        }
        if (args[0] === 'network' && args[1] === 'connect' && args[2] === 'deleted-app_default') {
            return { code: 1, stdout: '', stderr: 'Error response from daemon: network deleted-app_default not found' };
        }
        return f.run(command);
    } };
    expect(await ensureNativeCaddyContainer(input, { ...options, run: async command => {
        if (command.args[2] === 'network' && command.args[3] === 'ls') return { code: 1, stdout: '', stderr: 'permission denied' };
        return options.run(command);
    } })).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable', details: { requiredFact: 'caddyRoutedNetworks' } });
    expect(f.readContainer()).toBe(retained);
    expect(await ensureNativeCaddyContainer(input, options)).toMatchObject({ status: 'ready' });
    expect(f.readContainer()).not.toBe(retained);
    expect(f.readContainer().HostConfig.NetworkMode).toBe('routed-a');
    expect(f.readContainer().HostConfig.Mounts).toEqual(retained.HostConfig.Mounts);
    expect(f.readContainer().HostConfig.PortBindings).toEqual(retained.HostConfig.PortBindings);
    expect(Object.keys(f.readContainer().NetworkSettings.Networks).sort()).toEqual(['incumbent-draining', 'routed-a', 'routed-b']);
    expect(await readFile(autosave, 'utf8')).toBe(saved);
    const before = f.commands.length;
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    expect(f.commands.slice(before).every(command => command.args[3] === 'ls' || command.args[3] === 'inspect')).toBe(true);
});

it.each(['retained-primary-id', 'deleted-primary-id', 'replaced-attachment-id'] as const)(
    'reconciles stopped Caddy against live network IDs: %s', async scenario => {
    const f = await fixture(false); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    await f.closeAdmin();
    const retained = f.readContainer();
    const liveId = 'a'.repeat(64), deletedId = 'd'.repeat(64);
    retained.HostConfig.NetworkMode = scenario === 'deleted-primary-id' ? deletedId : liveId;
    retained.NetworkSettings.Networks['routed-a'] = { NetworkID: scenario === 'replaced-attachment-id' ? deletedId : liveId };
    retained.State = { Running: false, Status: 'created' };
    expect(await ensureNativeCaddyContainer(f.input, { ...f.options(), run: async command => {
        if (command.args[2] === 'network' && command.args[3] === 'ls') return ok(`${liveId} routed-a\n${'b'.repeat(64)} routed-b\n`);
        return f.run(command);
    } })).toMatchObject({ status: 'ready' });
    if (scenario === 'retained-primary-id') expect(f.readContainer()).toBe(retained);
    else expect(f.readContainer()).not.toBe(retained);
    expect(Object.keys(f.readContainer().NetworkSettings.Networks).sort()).toEqual(['routed-a', 'routed-b']);
});

it('preserves an owned stopped Caddy on an unrelated exit-128 not-found error and returns a typed failure', async () => {
    const f = await fixture(false); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    await f.closeAdmin();
    const retained = f.readContainer();
    retained.State = { Running: false, Status: 'created', ExitCode: 128,
        Error: 'failed to mount volume: volume missing-volume not found' };
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'unavailable', reason: 'native_effect_failed',
        details: { failure: { stepId: 'caddy-container-start' }, remedy: expect.any(String) } });
    expect(f.readContainer()).toBe(retained);
});

it('keeps no-network origins container-only and refuses a foreign or incompatible owned container without replacing it', async () => {
    const f = await fixture(false); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    expect(f.readContainer().HostConfig.PortBindings).toEqual({});
    expect(readCaddyContainerFirewallExposures(f.input)).toEqual([]);
    const before = f.commands.length;
    f.readContainer().Config.Labels = {};
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toEqual({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    expect(f.commands.slice(before).every(command => command.args[3] === 'ls' || command.args[3] === 'inspect')).toBe(true);
});

it.skipIf(process.platform === 'win32').each(['created', 'created beside Tailscale', 'running', 'exited', 'custom binding'] as const)(
    'recovers only the never-started owned public Caddy for private ingress: %s', async state => {
    const f = await fixture(false); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    await f.closeAdmin();
    const retained = f.readContainer();
    retained.State = { Running: state === 'running', Status: state === 'custom binding' ? 'created' : state, ExitCode: 128 };
    if (state === 'created beside Tailscale') retained.State.Status = 'created';
    retained.HostConfig.PortBindings = Object.fromEntries(nativeCaddyProfile.publicPortRequirements.map(port => [
        `${port.containerPort}/${port.protocol}`, [{ HostIp: state === 'created beside Tailscale' ? '203.0.113.7' : '0.0.0.0', HostPort: String(port.hostPort) }],
    ]));
    if (state === 'custom binding') retained.HostConfig.PortBindings['9000/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '9000' }];
    retained.NetworkSettings.Networks = {};
    const autosave = join(f.input.stateDirectory, 'config', 'caddy', 'autosave.json');
    await writeFile(autosave, '{"retainedDomain":"other-app.example"}');
    const before = f.commands.length;
    const result = await ensureNativeCaddyContainer(f.input, f.options());
    if (state === 'created' || state === 'created beside Tailscale') {
        expect(result).toMatchObject({ status: 'ready' });
        expect(f.readContainer()).not.toBe(retained);
        expect(f.readContainer().HostConfig.PortBindings).toEqual({});
        expect(f.readContainer().State.Running).toBe(true);
        expect(Object.keys(f.readContainer().NetworkSettings.Networks)).toEqual(['routed-a', 'routed-b']);
    } else {
        expect(result).toEqual({ status: 'unavailable', reason: 'foreign_effect_conflict' });
        expect(f.readContainer()).toBe(retained);
        expect(f.commands.slice(before).every(command => command.args[3] === 'ls' || command.args[3] === 'inspect')).toBe(true);
    }
    expect(await readFile(autosave, 'utf8')).toBe('{"retainedDomain":"other-app.example"}');
});

it.skipIf(process.platform === 'win32')('adds admitted public listeners and publications to the retained owned private-only Caddy without losing routes or networks', async () => {
    const f = await fixture(false, true); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    await f.closeAdmin();
    f.readContainer().NetworkSettings.Networks['incumbent-draining'] = {};
    const foreign = { '@id': 'another-domain', handle: [{ handler: 'static_response', status_code: 204 }] };
    const config = { admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: {
        http: { servers: { private: { listen: [':9381'], automatic_https: { disable: true }, routes: [foreign] } } },
    } };
    await mkdir(f.input.adminDirectory, { recursive: true });
    await writeFile(join(f.input.stateDirectory, 'initial.json'), JSON.stringify(config));
    const writes: string[] = [];
    const server = createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json');
        response.setHeader('Etag', '"retained"');
        if (request.method === 'GET') { response.end(JSON.stringify(config)); return; }
        expect(request.method).toBe('PUT');
        writes.push(request.url!);
        let body = ''; for await (const chunk of request) body += String(chunk);
        const path = request.url!.slice('/config/'.length).split('/').filter(Boolean).map(decodeURIComponent);
        let parent: object = config;
        for (const key of path.slice(0, -1)) parent = Reflect.get(parent, key);
        Reflect.set(parent, path.at(-1)!, JSON.parse(body));
        response.end('{}');
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(join(f.input.adminDirectory, 'admin.sock'), resolve); });
    servers.push(server);
    const publicBindings = [{ requirementId: 'https', exposure: 'public' as const, hostAddress: '0.0.0.0',
        hostPort: 443, containerPort: 443, protocol: 'tcp' as const }];
    const desired = { ...config, apps: { ...config.apps, http: { servers: { ...config.apps.http.servers,
        public: { listen: [':443'], tls_connection_policies: [{}], routes: [] } } },
        tls: { automation: { policies: [] }, certificates: { load_pem: [] } } } };
    const input = { ...f.input, publicBindings, initialConfig: JSON.stringify(desired) };
    let firewallSettlements = 0;
    const options = { ...f.options(), settleBindings: async () => { firewallSettlements++; } };
    expect(await ensureNativeCaddyContainer(input, options)).toMatchObject({ status: 'ready' });
    expect(f.readContainer().HostConfig.PortBindings).toEqual({ '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }] });
    expect(Object.keys(f.readContainer().NetworkSettings.Networks)).toContain('incumbent-draining');
    expect(config.apps.http.servers.private.routes).toEqual([foreign]);
    expect(await observeNativeCaddyContainer(input, { run: f.run })).toMatchObject({ status: 'ready', servers: expect.arrayContaining([
        expect.objectContaining({ serverId: 'public', tls: true, endpoints: [{ hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443 }] }),
    ]) });
    const effects = f.commands.filter(command => ['stop', 'rm', 'create', 'start'].includes(command.args[3] ?? '')).length;
    expect(await ensureNativeCaddyContainer(input, options)).toMatchObject({ status: 'ready' });
    expect(f.commands.filter(command => ['stop', 'rm', 'create', 'start'].includes(command.args[3] ?? ''))).toHaveLength(effects);
    expect(writes).toEqual(['/config/apps/tls', '/config/apps/http/servers/public']);
    expect(firewallSettlements).toBe(2);
});

it.skipIf(process.platform === 'win32')('adds an admitted privateBinding to a retained running public-only Caddy without losing public publications or networks', async () => {
    const f = await fixture(true, true); await f.setup();
    const publicBindings = nativeCaddyProfile.publicPortRequirements.map(({ id, ...requirement }) => ({
        ...requirement, requirementId: id, hostAddress: '0.0.0.0',
    }));
    const publicOnlyInput = { ...f.input, privateBinding: undefined, publicBindings };
    expect(await ensureNativeCaddyContainer(publicOnlyInput, f.options())).toMatchObject({ status: 'ready' });
    expect(f.readContainer().HostConfig.PortBindings).toEqual({
        '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }],
        '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }],
    });
    f.readContainer().NetworkSettings.Networks['incumbent-public'] = {};
    const withPrivateInput = { ...f.input, publicBindings };
    expect(await ensureNativeCaddyContainer(withPrivateInput, f.options())).toMatchObject({ status: 'ready' });
    expect(f.readContainer().HostConfig.PortBindings).toEqual({
        '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }],
        '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }],
        [`${f.input.originPort}/tcp`]: [{ HostIp: f.input.privateBinding!.exposure.hostAddress, HostPort: String(f.input.originPort) }],
    });
    expect(Object.keys(f.readContainer().NetworkSettings.Networks)).toContain('incumbent-public');
});

it('settles bindings after ownership validation and before creating or starting Caddy', async () => {
    const f = await fixture(); await f.setup();
    const effects: number[] = [];
    const options = { ...f.options(), settleBindings: async () => {
        effects.push(f.commands.filter(command => ['create', 'start', 'connect'].includes(command.args[3] ?? '')).length);
    } };
    expect(await ensureNativeCaddyContainer(f.input, options)).toMatchObject({ status: 'ready' });
    expect(effects).toEqual([0]);
    f.readContainer().State.Running = false;
    f.readContainer().Config.Labels = {};
    expect(await ensureNativeCaddyContainer(f.input, options)).toEqual({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    expect(effects).toEqual([0]);
});

it('does not retry an unknown Docker create outcome; the next admission adopts the exact owned container', async () => {
    const f = await fixture(); await f.setup(); f.loseCreate();
    await expect(ensureNativeCaddyContainer(f.input, f.options())).rejects.toThrow('lost Docker response');
    expect(f.commands.filter(command => command.args[3] === 'create')).toHaveLength(1);
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    expect(f.commands.filter(command => command.args[3] === 'create')).toHaveLength(1);
});

it('refuses unenforceable private exposure and propagates cancellation before a native effect', async () => {
    const f = await fixture(); await f.setup();
    expect(await ensureNativeCaddyContainer({ ...f.input, privateBinding: { ...f.input.privateBinding!, interfaceName: '' } }, f.options()))
        .toEqual({ status: 'unavailable', reason: 'private_scope_unenforceable' });
    expect(f.commands.some(command => command.executable === 'docker')).toBe(false);
    const abort = new AbortController(); abort.abort();
    await expect(ensureNativeCaddyContainer(f.input, { ...f.options(), signal: abort.signal })).rejects.toThrow();
});

it('publishes the selected IPv6 address literally and restores a stopped owned container without recreating it', async () => {
    const f = await fixture(); await f.setup();
    const input = { ...f.input, privateBinding: { ...f.input.privateBinding!, exposure: { ...f.input.privateBinding!.exposure, hostAddress: 'fd7a:115c:a1e0::42' } } };
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    expect(f.readContainer().HostConfig.PortBindings).toEqual({ '9381/tcp': [{ HostIp: 'fd7a:115c:a1e0::42', HostPort: '9381' }] });
    f.readContainer().State.Running = false;
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    expect(f.commands.filter(command => command.args[3] === 'create')).toHaveLength(1);
    expect(f.readContainer().State.Running).toBe(true);
});

it.skipIf(process.platform === 'win32')('keeps an owned Caddy that an earlier Happier version started from another image', async () => {
    const f = await fixture(false); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    const retained = f.readContainer(), before = f.commands.length;
    retained.Config.Image = 'docker.io/library/caddy@sha256:earlier';
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    expect(await observeNativeCaddyContainer(f.input, { run: f.run })).toMatchObject({ status: 'ready' });
    expect(f.readContainer()).toBe(retained);
    expect(f.commands.slice(before).every(command => ['ls', 'inspect'].includes(command.args[3]!))).toBe(true);
});

it.skipIf(process.platform === 'win32').each(['pulled', 'refused'] as const)('gets the current image before it takes an owned Caddy with an earlier one away: %s', async outcome => {
    const f = await fixture(false); await f.setup();
    expect(await ensureNativeCaddyContainer(f.input, f.options())).toMatchObject({ status: 'ready' });
    const retained = f.readContainer(), stoppedWhenPulled: boolean[] = [];
    retained.Config.Image = 'docker.io/library/caddy@sha256:earlier';
    retained.HostConfig.NetworkMode = 'deleted-app_default';
    const result = await ensureNativeCaddyContainer(f.input, { ...f.options(), run: async command => {
        const args = command.args.slice(2);
        if (args[0] === 'image' && args[1] === 'inspect') return { code: 1, stdout: '', stderr: 'No such image' };
        if (args[0] === 'image' && args[1] === 'pull') {
            stoppedWhenPulled.push(f.readContainer() !== retained || !retained.State.Running);
            return outcome === 'pulled' ? ok() : { code: 1, stdout: '', stderr: 'registry unavailable' };
        }
        return f.run(command);
    } });
    expect(stoppedWhenPulled).toEqual([false]);
    if (outcome === 'pulled') {
        expect(result).toMatchObject({ status: 'ready' });
        expect(f.readContainer().Config.Image).toBe(nativeCaddyImage);
    } else {
        expect(result).toMatchObject({ status: 'unavailable', reason: 'native_effect_failed' });
        expect(f.readContainer()).toBe(retained);
        expect(retained.State.Running).toBe(true);
    }
});

it.skipIf(process.platform === 'win32').each(['changed', 'left', 'other network still there', 'other network down'] as const)(
    'follows the private address of this computer and keeps other Domains: %s', async scenario => {
    const f = await fixture(); await f.setup();
    const publicBindings = [{ requirementId: 'https', exposure: 'public' as const, hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443, protocol: 'tcp' as const }];
    const input = { ...f.input, publicBindings };
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    const retained = f.readContainer(), before = f.commands.length;
    const autosave = join(f.input.stateDirectory, 'config', 'caddy', 'autosave.json');
    await writeFile(autosave, '{"retainedDomain":"other-app.example"}');
    const { network } = existingCaddyBindingsFixture();
    const joined = { ...network, networkIdentity: 'tailnet-b', addresses: ['100.70.80.91'] };
    const privateNetworks = scenario === 'left' ? [] : scenario === 'changed' ? [joined]
        : [joined, scenario === 'other network down' ? { ...network, state: 'stopped' as const, addresses: [] } : network];
    const { privateBinding, ...withoutPrivate } = input;
    const next = scenario === 'left' ? withoutPrivate
        : { ...input, privateBinding: { ...privateBinding!, exposure: { ...privateBinding!.exposure, networkIdentity: 'tailnet-b', hostAddress: '100.70.80.91' } } };
    const result = await ensureNativeCaddyContainer(next, { ...f.options(), privateNetworks });
    if (scenario === 'left') {
        expect(result).toMatchObject({ status: 'ready' });
        expect(f.readContainer()).toBe(retained);
        expect(retained.State.Running).toBe(true);
    } else if (scenario === 'changed') {
        expect(result).toMatchObject({ status: 'ready' });
        expect(f.readContainer().HostConfig.PortBindings).toEqual({ '9381/tcp': [{ HostIp: '100.70.80.91', HostPort: '9381' }], '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }] });
        expect(f.readContainer().HostConfig.Mounts).toEqual(retained.HostConfig.Mounts);
        expect(await readFile(autosave, 'utf8')).toBe('{"retainedDomain":"other-app.example"}');
    } else {
        expect(result).toEqual({ status: 'unavailable', reason: 'foreign_effect_conflict' });
        expect(f.readContainer()).toBe(retained);
        expect(f.commands.slice(before).every(command => ['ls', 'inspect'].includes(command.args[3]!))).toBe(true);
    }
});

it('needs no permit for a private address this computer no longer has', async () => {
    const f = existingCaddyBindingsFixture();
    const moved = { ...f.network, addresses: ['100.70.80.91'] };
    const result = await observeNativeCaddyFirewallBindings({ ...f.input, privateNetworks: [moved] }, { run: f.run });
    expect(result).toMatchObject({ status: 'ready', bindings: { publicBindings: [{ hostPort: 80 }, { hostPort: 443 }, { hostPort: 443 }] } });
    expect(result).not.toHaveProperty('bindings.privateBinding');
});

it('publishes only explicit public edge bindings and exposes them through the same firewall declaration', async () => {
    const f = await fixture(false); await f.setup();
    const input = { ...f.input, publicBindings: [{ requirementId: 'edge-https', exposure: 'public' as const,
        hostAddress: '203.0.113.7', hostPort: 8443, containerPort: 443, protocol: 'tcp' as const }] };
    expect(await ensureNativeCaddyContainer(input, f.options())).toMatchObject({ status: 'ready' });
    expect(f.readContainer().HostConfig.PortBindings).toEqual({ '443/tcp': [{ HostIp: '203.0.113.7', HostPort: '8443' }] });
    expect(readCaddyContainerFirewallExposures(input)).toEqual(input.publicBindings);
});

it.each([
    { hostPort: 8443, containerPort: 9381 },
    { hostPort: 9381 },
])('refuses a public binding to the private origin before Docker access: %j', async binding => {
    const f = await fixture(false); await f.setup();
    const input = { ...f.input, publicBindings: [{ requirementId: 'public-origin', exposure: 'public' as const,
        hostAddress: '203.0.113.7', protocol: 'tcp' as const, ...binding }] };
    expect(await ensureNativeCaddyContainer(input, f.options())).toEqual({ status: 'unavailable', reason: 'private_scope_unenforceable' });
    expect(f.commands).toEqual([]);
});

it('treats a failed Docker observation as unavailable rather than absent', async () => {
    const f = await fixture(false); await f.setup();
    const reads: MachineSetupNativeCommand[] = [];
    expect(await ensureNativeCaddyContainer(f.input, { ...f.options(), run: async command => {
        reads.push(command);
        return { code: 1, stdout: '', stderr: 'Docker access denied' };
    } })).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable', details: {
        failure: { requiredFact: 'caddyContainer' },
    } });
    expect(reads.every(command => command.args[3] === 'ls' || command.args[3] === 'inspect')).toBe(true);
});

it.skipIf(process.platform === 'win32')('settles a Docker missing-network start as a typed Domain failure with a remedy', async () => {
    const f = await fixture(false); await f.setup();
    const result = await ensureNativeCaddyContainer(f.input, { ...f.options(), run: async command => {
        if (command.args.includes('start')) return { code: 1, stdout: '',
            stderr: 'Error response from daemon: network deleted-app_default not found' };
        if (command.args.includes('{{json .State}}')) return ok(JSON.stringify({ ExitCode: 128,
            Error: 'failed to set up container networking: network deleted-app_default not found' }));
        return f.run(command);
    } });
    expect(result).toMatchObject({ status: 'unavailable', reason: 'native_effect_failed', details: {
        failure: { kind: 'native_effect_failed', stepId: 'caddy-container-start', containerExitCode: 128,
            nativeCommand: { command: 'docker', phase: 'start', exitCode: 1 }, containerError: 'container_start_failed' },
        remedy: expect.any(String),
    } });
    expect(f.commands.some(command => command.args.includes('wait'))).toBe(false);
});
