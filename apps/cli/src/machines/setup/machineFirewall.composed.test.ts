import { join } from 'node:path';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { PassThrough, Writable } from 'node:stream';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkMachineSetupEffectPlan, createMachineSetupNativeBackend,
    type MachineSetupEffectPlanV1, type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from '@happier-dev/cli-common/machineSetup';
import type { MachineAdminAccessObservationV1, MachineRecipeStepV1 } from '@happier-dev/protocol';
import { MachineElevatedResultV1Schema } from '@happier-dev/protocol/machines/adminAccessV1';
import { runElevatedEffect, runElevatedMachineFirewallPlans, type MachineElevationDependencies, type MachineElevationSpawn } from '../adminAccess/runElevatedEffect';
import { runMachineSetupEffectInternal } from './effectInternal';
import { MachineEffectInternalRecordSchema, MachineEffectInternalRequestSchema } from './effectInternalProtocol';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { MachineFirewallTransitionIntentV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { inspectMachineReachabilityNativeFirewall } from '../reachability/inspectMachineReachabilityNativeFirewall';
import { settleMachineCaddyFirewallForHost as settleCaddyFirewall, settleMachinePrivateWorkloadFirewallForHost as settleWorkloadFirewall } from '../reachability/machineReachabilityHost';
import { nativeCaddyImage } from '@happier-dev/cli-common/machineSetup';
import { observeOwnDaemonReachability } from '../reachability/observeOwnDaemonReachability';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-machine-recipes/manifest';
import { createEmptyMachineSetupDesiredV1, machineSetupItemKeyV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { configuration } from '@/configuration';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { prepareMachineSetupPlanV1 } from './prepareMachineSetupPlan';
import { BACKUP_RECEIVER_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { projectBackupReceiverPlanResults } from './backupReceiverResult';
import { observeMachineSetupInitialPresence } from './initialPresence';
import { applyMachineSetup } from './applyMachineSetup';
import { createDeferred } from '@/testkit/async/deferred';
import { finishArmedCreationSetup } from './armedCreationSetup';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

// Genuine OS boundary only. All file bytes, native backend, schema/digest,
// elevation framing, root entry and undo execution remain real.
const os = vi.hoisted((): { root: string; owners: Map<number, { uid: number; gid: number }>;
    interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> } => ({ root: '', owners: new Map(), interfaces: {} }));
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), networkInterfaces: () => os.interfaces }));
vi.mock('node:fs/promises', async importOriginal => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    const path = (value: import('node:fs').PathLike) => typeof value === 'string' && value.startsWith('/')
        && !value.startsWith(os.root + '/') && value !== os.root ? join(os.root, value) : value;
    return { ...fs,
        async lstat(value: import('node:fs').PathLike) {
            const stat = await fs.lstat(path(value)), owner = os.owners.get(stat.ino) ?? { uid: 0, gid: 0 };
            return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, owner) as typeof stat;
        },
        readFile: ((value: import('node:fs').PathLike, ...args: unknown[]) => Reflect.apply(fs.readFile, fs, [path(value), ...args])),
        readlink: ((value: import('node:fs').PathLike, ...args: unknown[]) => Reflect.apply(fs.readlink, fs, [path(value), ...args])),
        writeFile: ((value: import('node:fs').PathLike, ...args: unknown[]) => Reflect.apply(fs.writeFile, fs, [path(value), ...args])),
        chmod: (value: import('node:fs').PathLike, mode: number) => fs.chmod(path(value), mode),
        async chown(value: import('node:fs').PathLike, uid: number, gid: number) { os.owners.set((await fs.lstat(path(value))).ino, { uid, gid }); },
        mkdir: ((value: import('node:fs').PathLike, ...args: unknown[]) => Reflect.apply(fs.mkdir, fs, [path(value), ...args])),
        async mkdtemp(value: string) { return (await fs.mkdtemp(String(path(value)))).slice(os.root.length); },
        rename: (from: import('node:fs').PathLike, to: import('node:fs').PathLike) => fs.rename(path(from), path(to)),
        rm: ((value: import('node:fs').PathLike, ...args: unknown[]) => Reflect.apply(fs.rm, fs, [path(value), ...args])),
        rmdir: (value: import('node:fs').PathLike) => fs.rmdir(path(value)),
        unlink: (value: import('node:fs').PathLike) => fs.unlink(path(value)),
    };
});
afterEach(async () => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    if (os.root) await fs.rm(os.root, { recursive: true, force: true });
    os.root = ''; os.owners.clear(); os.interfaces = {}; vi.restoreAllMocks();
});
// The daemon reads the same computer without root: every test goes through its view first.
let isFirewallOn: () => Promise<boolean> = async () => { throw new Error('Expected a firewall fixture'); };
/** The daemon's own Docker. It differs from root's when the daemon runs a rootless one. */
let daemonDocker: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
const denied = async (): Promise<MachineSetupNativeCommandResult> => ({ code: 1, stdout: '', stderr: 'Access denied' });
const daemonRun = (command: MachineSetupNativeCommand) => command.executable === 'docker' ? daemonDocker(command) : denied();
const settleMachineCaddyFirewallForHost: typeof settleCaddyFirewall = input => settleCaddyFirewall({ isFirewallOn, runNative: daemonRun, ...input });
const settleMachinePrivateWorkloadFirewallForHost: typeof settleWorkloadFirewall = input => settleWorkloadFirewall({ isFirewallOn, runNative: daemonRun, ...input });
const rulesPath = '/etc/happier/firewall/rules.nft', unitPath = '/etc/systemd/system/happier-firewall.service';

// The retained full-value serialization is pinned by the captured pre-cut
// vector in cli-common/machineSetup/interpreter.test.ts. Use the same canonical
// JSON owner to project real native plans, not a second production writer.
function retainedPlan(plan: MachineSetupEffectPlanV1): MachineSetupEffectPlanV1 {
    const { planDigest: _digest, ...contents } = plan;
    return { ...plan, planDigest: createHash('sha256').update(createCanonicalJsonSigningInput(contents)).digest('hex') };
}

async function fixture(mode: 'ask' | 'preauthorized', delayProgress = false) {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    os.root = await fs.mkdtemp(join(tmpdir(), 'happier-firewall-p10-'));
    const disk = (path: string) => path.startsWith(os.root + '/') ? path : join(os.root, path);
    for (const path of ['/etc/happier/firewall', '/etc/systemd/system', '/usr/sbin', '/proc/1']) await fs.mkdir(disk(path), { recursive: true, mode: 0o755 });
    await fs.writeFile(disk('/proc/1/comm'), 'systemd\n');
    await fs.writeFile(disk('/usr/sbin/nft'), 'system executable OS fixture', { mode: 0o755 });
    let table: string | undefined, enabled = false, active = false;
    let routes4: unknown = [{ dst: 'default', dev: 'ens18', gateway: '10.10.0.1' }], routes6: unknown = [];
    let ssh4 = '', ssh6 = '', udp4 = '', links: unknown = [];
    let nativePolicy: unknown;
    // OS readback follows the SSH rules actually installed by the root writer.
    // Explicit policy fixtures still exercise unsupported/native failure cases.
    const installedSshPolicy = () => ({ nftables: [
        { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'accept' } },
        ...(table ?? '').split('\n').flatMap(line => {
            const permit = /^\s*((?:(?:iifname "[^"]+"|meta nfproto \S+|ip6? [sd]addr \S+) )+)(tcp|udp) dport (\d+) accept\s*$/.exec(line);
            if (!permit) return [];
            return [{ rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
                ...[...permit[1]!.matchAll(/iifname "([^"]+)"|nfproto (\S+)|(ip6?) ([sd]addr) (\S+)/g)].map(([, device, family, protocol, field, address]) => {
                    if (device) return { match: { op: '==', left: { meta: { key: 'iifname' } }, right: device } };
                    if (family) return { match: { op: '==', left: { meta: { key: 'nfproto' } }, right: family } };
                    const [addr, length] = address!.split('/');
                    return { match: { op: '==', left: { payload: { protocol, field } }, right: field === 'daddr' ? addr
                        : { prefix: { addr, len: Number(length ?? (protocol === 'ip' ? 32 : 128)) } } } };
                }),
                { match: { op: '==', left: { payload: { protocol: permit[2], field: 'dport' } }, right: Number(permit[3]) } },
                { accept: null },
            ] } }];
        }),
        { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
            { match: { op: '==', left: { ct: { key: 'state' } }, right: 'new' } }, { drop: null },
        ] } },
    ] });
    const events: ('prompt' | 'native')[] = [];
    os.interfaces = {};
    const calls: MachineSetupNativeCommand[] = [];
    // No container of Happier's unless a test installs one.
    let docker = async (command: MachineSetupNativeCommand): Promise<MachineSetupNativeCommandResult> => {
        if (command.args[0] === 'container' && command.args[1] === 'ls') return { code: 0, stdout: '', stderr: '' };
        throw new Error('Unexpected Docker boundary');
    };
    let beforeFirewallProbe: (() => Promise<void>) | undefined;
    let sshHostKeyPath: string | undefined;
    const runNative = async (command: MachineSetupNativeCommand): Promise<MachineSetupNativeCommandResult> => {
        calls.push(command); events.push('native'); const args = command.args;
        if (command.executable === 'docker') return docker(command);
        if (command.executable === '/usr/sbin/sshd' && sshHostKeyPath) {
            return { code: 0, stdout: args.includes('-T') ? `hostkey ${sshHostKeyPath}\nforcecommand internal-sftp\n` : '', stderr: '' };
        }
        if (command.executable === 'ip') {
            if (args.includes('route')) return { code: 0, stdout: JSON.stringify(args.includes('-4') ? routes4 : routes6), stderr: '' };
            if (args.includes('link')) return { code: 0, stdout: JSON.stringify(links), stderr: '' };
        }
        if (command.executable === 'ss' && args.includes('established')) return { code: 0, stdout: '', stderr: '' };
        if (command.executable === 'ss') return { code: 0, stdout: args.some(arg => arg.includes('lun')) ? args.includes('-4') ? udp4 : '' : args.includes('-4') ? ssh4 : ssh6, stderr: '' };
        if (command.executable === 'getent') {
            const account = args.at(-1)!, uid = account === 'root' ? 0 : 1001;
            return { code: 0, stdout: args.includes('passwd') ? `${account}:x:${uid}:${uid}::/home/test:/bin/sh\n` : `${account}:x:${uid}:\n`, stderr: '' };
        }
        if (command.executable === '/usr/sbin/nft') {
            if (args.includes('--version')) {
                await beforeFirewallProbe?.();
                return { code: 0, stdout: 'nftables v1.0.9\n', stderr: '' };
            }
            if (args.includes('-c')) return { code: 0, stdout: '', stderr: '' };
            if (args.includes('tables')) return { code: 0, stdout: JSON.stringify({ nftables: table ? [{ table: { family: 'inet', name: 'happier' } }] : [] }), stderr: '' };
            if (args.includes('-j') && args.includes('table')) return {
                code: table && nativePolicy !== null ? 0 : 1,
                stdout: JSON.stringify(nativePolicy === undefined ? installedSshPolicy() : nativePolicy), stderr: '',
            };
            if (args.includes('list')) return { code: table ? 0 : 1, stdout: table ?? '', stderr: '' };
            if (args.includes('-f')) { table = await fs.readFile(disk(args[args.indexOf('-f') + 1]!), 'utf8'); return { code: 0, stdout: '', stderr: '' }; }
            if (args[0] === 'delete') { table = undefined; return { code: 0, stdout: '', stderr: '' }; }
        }
        if (command.executable === 'systemctl') {
            if (args[0] === 'show') return { code: 0, stdout: `LoadState=${await fs.lstat(disk(unitPath)).then(() => true, () => false) ? 'loaded' : 'not-found'}\nUnitFileState=${enabled ? 'enabled' : 'disabled'}\nActiveState=${active ? 'active' : 'inactive'}\n`, stderr: '' };
            if (args[0] === 'enable') enabled = true;
            else if (args[0] === 'disable') enabled = false;
            else if (args[0] === 'start') active = true;
            else if (args[0] === 'stop') active = false;
            else if (args[0] !== 'daemon-reload') throw new Error('Unexpected native service boundary');
            return { code: 0, stdout: '', stderr: '' };
        }
        throw new Error('Unexpected native boundary');
    };
    const backend = createMachineSetupNativeBackend({ run: runNative, daemonUsername: 'happier', platform: 'linux' });
    // nftables answers root only; systemd's unit state is readable by everyone.
    const daemonView = createMachineSetupNativeBackend({ daemonUsername: 'happier', platform: 'linux', run: async command =>
        command.executable === '/usr/sbin/nft' && !command.args.includes('--version')
            ? { code: 1, stdout: '', stderr: 'Operation not permitted (you must be root)' }
            : command.executable === 'systemctl' && command.args[0] === 'show' || command.args.includes('--version')
                ? (async () => { const seen = calls.length, count = events.length; const result = await runNative(command);
                    calls.splice(seen); events.splice(count); return result; })()
                : { code: 1, stdout: '', stderr: 'Access denied' } });
    isFirewallOn = () => daemonView.isFirewallOn!();
    daemonDocker = denied;
    const launches: unknown[] = [];
    const frames: unknown[] = [], authentication: string[] = [], boundaryFailures: unknown[] = [];
    let lateProgressAfterCancel = false;
    const spawn: MachineElevationSpawn = invocation => {
        const invocationMode = invocation.args.includes('-S') ? 'ask' : 'preauthorized';
        launches.push(invocation);
        const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
        const rootInput = invocationMode === 'ask' ? new PassThrough() : stdin;
        const signal = new AbortController();
        const heldProgress: Buffer[] = [];
        // Delay genuine already-produced records only at the stdout transport
        // boundary, then deliver them before the authoritative terminal.
        const rootOutput = delayProgress ? new Writable({ write(chunk: Buffer, _encoding, done) {
            const record = MachineEffectInternalRecordSchema.parse(JSON.parse(chunk.toString('utf8')));
            if (record.type === 'progress' && record.phase === 'apply' && record.status === 'started') {
                heldProgress.push(Buffer.from(chunk)); done(); return;
            }
            if (record.type === 'result' && record.result.status !== 'checked') {
                lateProgressAfterCancel = signal.signal.aborted && heldProgress.length > 0;
                for (const progress of heldProgress.splice(0)) stdout.write(progress);
            }
            stdout.write(chunk); done();
        } }) : stdout;
        const authenticated = invocationMode === 'ask' ? new Promise<void>(resolve => {
            stdin.once('data', (chunk: Buffer) => {
                authentication.push(chunk.toString('utf8')); chunk.fill(0);
                stdin.pipe(rootInput); resolve();
            });
            queueMicrotask(() => stderr.write('[happier-sudo-password:operator]\n'));
        }) : Promise.resolve();
        rootInput.on('data', (chunk: Buffer) => { frames.push(JSON.parse(chunk.toString('utf8'))); });
        const running = authenticated.then(() => runMachineSetupEffectInternal(invocation.args.slice(invocation.args.indexOf('effect-internal') + 1), {
            stdin: rootInput, stdout: rootOutput, signal: signal.signal, runNative, readUid: () => 0, platform: 'linux',
        })).catch(error => { boundaryFailures.push(error); return 1; });
        const settled = running.then(code => { stdout.end(); stderr.end(); return { code, signal: null }; });
        return { stdin, stdout, stderr, settled, async terminate() { signal.abort(); stdin.end(); rootInput.end(); await settled; } };
    };
    const observation: MachineAdminAccessObservationV1 = { version: 1, observedAt: 1, daemonUid: 1001,
        daemonUsername: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], passwordlessSudoToRoot: 'allowed',
        managedDropIn: 'valid', tailscaledOperator: { authorization: 'unknown' } };
    const verifyCurrent = vi.fn(async () => true), prompt = vi.fn(async () => {
        events.push('prompt'); return { password: 'one-use-password' };
    });
    const deps = { installationId: 'installation', installedCli: '/opt/happier/current/happier',
        readPolicy: async () => mode === 'ask' ? ({ version: 1 as const, mode, administratorUsername: 'operator' }) : ({ version: 1 as const, mode }),
        observe: async () => observation, verifyCurrent, prompt, spawn } satisfies MachineElevationDependencies;
    return { fs, disk, backend, calls, events, launches, frames, authentication, boundaryFailures, verifyCurrent, prompt, deps, readTable: () => table,
        setEffectiveTable(value: string) { table = value; },
        setSshHostKeyPath(value: string) { sshHostKeyPath = value; },
        setUdp(value: string) { udp4 = value; },
        setLinks(value: unknown) { links = value; },
        /** A person switches the firewall off by hand; the saved rules stay behind. */
        switchOff() { table = undefined; enabled = false; active = false; },
        /** The computer has just started: the unit is enabled and has not loaded the table yet. */
        reboot() { table = undefined; active = false; },
        serviceEnabled: () => enabled,
        async removeNft() { await fs.unlink(disk('/usr/sbin/nft')); },
        setNativePolicy(value: unknown) { nativePolicy = value; },
        setDocker(run: typeof docker) { docker = run; },
        holdFirewallProbe(run: NonNullable<typeof beforeFirewallProbe>) { beforeFirewallProbe = run; },
        async setFirewallFacts(input: Readonly<{ interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>; routes4?: unknown; routes6?: unknown;
            ssh4?: string; ssh6?: string; sshExecutableOwnedBy?: number }>) {
            os.interfaces = input.interfaces;
            if ('routes4' in input) routes4 = input.routes4;
            if ('routes6' in input) routes6 = input.routes6;
            ssh4 = input.ssh4 ?? ''; ssh6 = input.ssh6 ?? '';
            if (ssh4 || ssh6) {
                await fs.mkdir(disk('/proc/412'), { recursive: true, mode: 0o755 });
                await fs.writeFile(disk('/usr/sbin/sshd'), 'system sshd OS fixture', { mode: 0o755 });
                os.owners.set((await fs.lstat(disk('/usr/sbin/sshd'))).ino, { uid: input.sshExecutableOwnedBy ?? 0, gid: input.sshExecutableOwnedBy ?? 0 });
                await fs.symlink('/usr/sbin/sshd', disk('/proc/412/exe'));
            }
        },
        lateProgressAfterCancel: () => lateProgressAfterCancel };
}

/** The review a person reads before Happier's firewall is turned on, through the real recipe. */
async function reviewFirewall(f: Awaited<ReturnType<typeof fixture>>, tcp: string[] = ['8443'], revision = 0,
    privateNetworks: Parameters<typeof prepareMachineSetupPlanV1>[0]['privateNetworks'] = []) {
    const definition = PLUGIN_MANIFEST.contributes?.machineRecipes?.find(recipe => recipe.id === 'firewall');
    if (!definition) throw new Error('Expected the built-in Firewall recipe');
    const pluginId = PLUGIN_MANIFEST.id;
    const deps = { ...f.deps, readPolicy: async () => ({ version: 1 as const, mode: 'preauthorized' as const }) };
    const prepared = await prepareMachineSetupPlanV1({ privateNetworks,
        firewallObservation: { requestId: `turn-on-${revision}`, elevation: () => deps },
        runNative: async command => command.executable === '/usr/sbin/nft' && command.args.includes('--version')
            ? { code: 0, stdout: 'nftables v1.0.9', stderr: '' }
            : command.executable === 'docker' ? daemonDocker(command)
                : { code: 1, stdout: '', stderr: 'Operation not permitted' },
        readRecipes: async () => [{ id: `${pluginId}/${definition.id}`, pluginId,
            pluginVersion: PLUGIN_MANIFEST.version, definition }],
        input: { homeId: 'home', machineId: 'machine', mode: 'effects', sources: [{ kind: 'direct',
            setup: { items: [{ kind: 'softwareRecipe', selection: {
                ref: { pluginId, recipeId: definition.id, revision: definition.revision }, inputs: { open: { tcp } },
            } }] } }] },
        current: { status: 'ready', policy: { ...createEmptyMachineSetupDesiredV1(), revision }, metadataVersion: revision },
    });
    if ('errorCode' in prepared || !prepared.recipePlans?.length) throw new Error('Expected a Firewall recipe plan');
    return { recipePlans: prepared.recipePlans, deps };
}
/** A person turns it on, before the behaviour under test. */
async function turnFirewallOn(...input: Parameters<typeof reviewFirewall>) {
    const [f, , revision = 0] = input, { recipePlans, deps } = await reviewFirewall(...input);
    expect(await runElevatedEffect({ machineId: 'machine', operationId: `turn-on-${revision}`,
        effect: { kind: 'setupOperation', plans: recipePlans.map(({ plan }) => ({ plan })) } }, deps))
        .toMatchObject({ outcome: 'applied' });
    expect(f.readTable()).toContain('ct state new drop');
    for (const seen of [f.launches, f.frames, f.calls, f.events, f.authentication]) seen.length = 0;
    f.verifyCurrent.mockClear(); f.prompt.mockClear();
    return recipePlans[0]!.plan.nativeFacts[0]!;
}
/** Docker is the OS boundary: Happier's own Caddy with these published ports. */
function publishedCaddy(PortBindings: Record<string, { HostIp: string; HostPort: string }[]>, Mounts: unknown[] = []) {
    const container = { Id: 'owned-caddy', Name: '/happier-caddy',
        Config: { Image: nativeCaddyImage, Cmd: ['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json'],
            Labels: { 'dev.happier.machine-setup.recipe': 'caddy@1' } },
        HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Mounts, Binds: null, PortBindings },
        State: { Running: true }, NetworkSettings: { Networks: {}, Ports: null } };
    return async (command: MachineSetupNativeCommand) => {
        if (command.args[0] === 'container' && command.args[1] === 'ls') return { code: 0, stdout: JSON.stringify(container.Id), stderr: '' };
        if (command.args[0] === 'container' && command.args[1] === 'inspect') return { code: 0, stdout: JSON.stringify([container]), stderr: '' };
        if (command.args[0] === 'info') return { code: 0, stdout: JSON.stringify({ ID: 'engine', OperatingSystem: 'Ubuntu' }), stderr: '' };
        throw new Error('Protected firewall inventory must not mutate Docker');
    };
}
/** The same Caddy with its live configuration, read over its real admin socket. */
async function servingCaddy(PortBindings: Parameters<typeof publishedCaddy>[0], servers: Record<string, { listen: string[]; routes: unknown[] }>) {
    const { mkdir, writeFile } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const directory = join(os.root, 'srv/caddy'), socket = join(directory, 'admin.sock');
    await mkdir(directory, { recursive: true });
    const config = () => ({ admin: { listen: 'unix//run/happier-caddy/admin.sock|0660' }, apps: { http: { servers } } });
    await writeFile(join(directory, 'happier.json'), JSON.stringify(config()));
    const admin = createServer((_request, response) => { response.end(JSON.stringify(config())); });
    await new Promise<void>((resolve, reject) => { admin.once('error', reject); admin.listen(socket, resolve); });
    return { docker: publishedCaddy(PortBindings, [{ Type: 'bind', Source: directory, Target: '/run/happier-caddy' },
        { Type: 'bind', Source: join(directory, 'happier.json'), Target: '/etc/caddy/happier.json' }]),
        close: () => new Promise<void>(resolve => { admin.close(() => resolve()); }) };
}
/** What a new Caddy answers before it serves any address. */
const seedRoute = { handle: [{ handler: 'static_response', status_code: 404 }], terminal: true };
const addressRoute = (host: string) => ({ '@id': host, match: [{ host: [host] }], handle: [{ handler: 'reverse_proxy' }] });
const externalInterface = (address: string): NetworkInterfaceInfo[] => [{ address, netmask: '255.255.255.0', family: 'IPv4',
    mac: '00:00:00:00:00:01', internal: false, cidr: `${address}/24` }];

describe('firewall through the same P10 installed root invocation', () => {
    const databaseShare = MachineFirewallTransitionIntentV1Schema.parse({ v: 1, kind: 'preserveSsh', caddy: {},
        publicSsh: { kind: 'closed' }, privateWorkloadBindings: { environmentId: 'database', bindings: [{
            exposure: { requirementId: 'postgres', exposure: 'privateNetwork', providerId: 'selected-provider',
                networkIdentity: 'selected-network', hostAddress: '100.96.0.4', hostPort: 25432, containerPort: 5432, protocol: 'tcp' },
            interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'],
        }] } }).privateWorkloadBindings!;
    const change = (f: Awaited<ReturnType<typeof fixture>>, operationId: string,
        input: Pick<Parameters<typeof settleCaddyFirewall>[0], 'caddy' | 'caddyObservation' | 'privateWorkloadBindings'>) =>
        machineNativeEffectAdmission.run({ operation: { operationId, kind: 'deployments.domains.remove' },
            keys: [{ kind: 'machineSetup' }] }, native => settleMachineCaddyFirewallForHost({ ...input, native, operationId,
            machineId: 'machine', installationId: 'installation', elevation: f.deps, readDaemonProof: async () => ({ status: 'ready' }),
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 } }));
    const https = { publicBindings: [{ requirementId: 'https', exposure: 'public' as const, hostAddress: '0.0.0.0',
        hostPort: 443, containerPort: 443, protocol: 'tcp' as const }] };
    const publicPorts = { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }], '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }] };

    it('keeps 443 while one address still needs it and closes it with the last one, for good', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4'), tun42: externalInterface('100.96.0.4') } });
        const servers = { secure: { listen: [':443'], routes: [addressRoute('one.test'), addressRoute('two.test'), seedRoute] as unknown[] },
            plain: { listen: [':80'], routes: [addressRoute('one.test'), addressRoute('two.test'), seedRoute] as unknown[] } };
        const caddy = await servingCaddy(publicPorts, servers);
        try {
            f.setDocker(caddy.docker);
            await turnFirewallOn(f);
            for (const port of [80, 443]) expect(f.readTable()).toContain(`tcp dport ${port} accept`);
            for (const server of Object.values(servers)) server.routes = [addressRoute('two.test'), seedRoute];
            await change(f, 'one-leaves', { caddy: {}, caddyObservation: { privateNetworks: [] } });
            for (const port of [80, 443]) expect(f.readTable()).toContain(`tcp dport ${port} accept`);
            for (const server of Object.values(servers)) server.routes = [seedRoute];
            await change(f, 'last-leaves', { caddy: {}, caddyObservation: { privateNetworks: [] } });
            for (const port of [80, 443]) expect(f.readTable()).not.toContain(`tcp dport ${port} accept`);
            expect(f.readTable()).toContain('tcp dport 8443 accept');
            // Caddy keeps publishing both ports; a later share must not open them again.
            await change(f, 'share', { caddy: {}, caddyObservation: { privateNetworks: [] }, privateWorkloadBindings: databaseShare });
            expect(f.readTable()).toContain('tcp dport 25432 accept');
            for (const port of [80, 443]) expect(f.readTable()).not.toContain(`tcp dport ${port} accept`);
            // Setting the firewall up again repairs a withdrawal that could not run.
            for (const server of Object.values(servers)) server.routes = [addressRoute('three.test')];
            await turnFirewallOn(f, ['9443'], 1);
            for (const port of [80, 443, 9443, 25432]) expect(f.readTable()).toContain(`tcp dport ${port} accept`);
        } finally { await caddy.close(); }
    });

    it('stays off when a person switched it off by hand, and finds Caddy when it is turned on again', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        await turnFirewallOn(f);
        f.switchOff();
        await change(f, 'address-while-off', { caddy: https });
        expect(f.readTable()).toBeUndefined();
        expect(f.serviceEnabled()).toBe(false);
        expect(f.calls.filter(call => call.args.includes('-f'))).toEqual([]);
        f.setDocker(publishedCaddy(publicPorts));
        await turnFirewallOn(f, ['8443'], 1);
        for (const port of [80, 443, 8443]) expect(f.readTable()).toContain(`tcp dport ${port} accept`);
    });

    it('keeps the addresses of a rootless Docker, which root cannot see, until the last one goes', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        const servers = { secure: { listen: [':443'], routes: [addressRoute('one.test')] as unknown[] },
            plain: { listen: [':80'], routes: [addressRoute('one.test')] as unknown[] } };
        const caddy = await servingCaddy(publicPorts, servers);
        try {
            daemonDocker = caddy.docker;
            await turnFirewallOn(f);
            for (const port of [80, 443]) expect(f.readTable()).toContain(`tcp dport ${port} accept`);
            for (const server of Object.values(servers)) server.routes = [seedRoute];
            await change(f, 'last-leaves', { caddy: {}, caddyObservation: { privateNetworks: [] } });
            for (const port of [80, 443]) expect(f.readTable()).not.toContain(`tcp dport ${port} accept`);
        } finally { await caddy.close(); }
    });

    it('believes a rootless Docker that serves nothing while the system Docker is stopped', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        f.setDocker(async () => ({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }));
        const servers = { secure: { listen: [':443'], routes: [addressRoute('one.test')] as unknown[] } };
        const caddy = await servingCaddy({ '443/tcp': publicPorts['443/tcp'] }, servers);
        const rootless = (containers: typeof daemonDocker): typeof daemonDocker => async command => command.args[0] === 'info'
            ? { code: 0, stdout: JSON.stringify({ ID: 'own', OperatingSystem: 'Ubuntu', OSType: 'linux', KernelVersion: '6.8',
                SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless'] }), stderr: '' }
            : containers(command);
        const none = rootless(async () => ({ code: 0, stdout: '', stderr: '' })), serving = rootless(caddy.docker);
        try {
            daemonDocker = none;
            await turnFirewallOn(f);
            await change(f, 'first', { caddy: https, caddyObservation: { privateNetworks: [] } });
            expect(f.readTable()).toContain('tcp dport 443 accept');
            daemonDocker = serving;
            servers.secure.routes = [seedRoute];
            await change(f, 'last-leaves', { caddy: {}, caddyObservation: { privateNetworks: [] } });
            expect(f.readTable()).not.toContain('tcp dport 443 accept');
            await change(f, 'again', { caddy: https, caddyObservation: { privateNetworks: [] } });
            expect(f.readTable()).toContain('tcp dport 443 accept');
        } finally { await caddy.close(); }
    });

    it('refuses instead of closing the addresses of a readable Caddy whose private network is down', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4'), tun42: externalInterface('100.96.0.4') } });
        f.setDocker(publishedCaddy({ ...publicPorts, '8080/tcp': [{ HostIp: '100.96.0.4', HostPort: '18080' }] }));
        daemonDocker = async command => ({ code: 0, stderr: '', stdout: command.args[0] === 'info' ? JSON.stringify({ ID: 'own',
            OperatingSystem: 'Ubuntu', OSType: 'linux', KernelVersion: '6.8', SecurityOptions: ['name=rootless'] }) : '' });
        await turnFirewallOn(f, ['8443'], 0, [{ provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'tailnet', displayName: null,
            dnsName: null, addresses: ['100.96.0.4'], state: 'ready', interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'], magicDnsEnabled: null }]);
        const before = f.readTable();
        expect(before).toContain('tcp dport 443 accept');
        await expect(change(f, 'network-down', { caddy: {}, caddyObservation: { privateNetworks: [] } })).rejects.toThrow();
        expect(f.readTable()).toBe(before);
    });

    it('counts as on after a restart, before its service has loaded the rules', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        await turnFirewallOn(f);
        f.reboot();
        await change(f, 'address-after-boot', { caddy: https });
        expect(f.readTable()).toContain('tcp dport 443 accept');
    });

    it.each(['nothing installed', 'nft missing', 'SSH unreadable', 'Caddy unreadable', 'access None', 'access Ask'] as const)(
        'leaves the computer alone when an address or a private share is added without Happier\'s firewall (%s)', async state => {
        const f = await fixture(state === 'access Ask' ? 'ask' : 'preauthorized');
        if (state === 'access None') f.deps.readPolicy = async () => ({ version: 1 as const, mode: 'none' as never });
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4'), tun42: externalInterface('100.96.0.4') },
            // A listener others can reach without a readable owner makes the retained-SSH fact unavailable.
            ssh4: state === 'SSH unreadable' ? 'LISTEN 0 128 0.0.0.0:2222 0.0.0.0:*\n' : '' });
        if (state === 'nft missing') await f.removeNft();
        if (state === 'Caddy unreadable') f.setDocker(async () => ({ code: null, errorCode: 'ENOENT', stdout: '', stderr: '' }));
        const readDaemonProof = vi.fn(async () => ({ status: 'ready' as const }));
        const input = { machineId: 'machine', installationId: 'installation', elevation: f.deps, readDaemonProof,
            basis: { kind: 'setup' as const, machineId: 'machine', desiredRevision: 0 } };
        await machineNativeEffectAdmission.run({ operation: { operationId: 'first-address', kind: 'deployments.domains.add' },
            keys: [{ kind: 'machineSetup' }] }, native => settleMachineCaddyFirewallForHost({ ...input, native, operationId: 'first-address',
            caddy: { publicBindings: [{ requirementId: 'https', exposure: 'public', hostAddress: '0.0.0.0',
                hostPort: 443, containerPort: 443, protocol: 'tcp' }] } }));
        await machineNativeEffectAdmission.run({ operation: { operationId: 'first-share', kind: 'deployments.deploy' },
            keys: [{ kind: 'machineSetup' }] }, native => settleMachinePrivateWorkloadFirewallForHost({ ...input, native, operationId: 'first-share',
            privateNetworks: [], privateWorkloadBindings: databaseShare }));
        expect(f.boundaryFailures).toEqual([]);
        expect(f.readTable()).toBeUndefined();
        // Nothing to change: no administrator access is asked for or used.
        expect(f.launches).toEqual([]);
        expect(f.prompt).not.toHaveBeenCalled();
        expect(readDaemonProof).not.toHaveBeenCalled();
        for (const path of [rulesPath, unitPath]) await expect(f.fs.lstat(f.disk(path))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(f.calls.filter(call => call.args.includes('-f') || call.args[0] === 'delete'
            || call.executable === 'systemctl' && call.args[0] !== 'show')).toEqual([]);
    });
    it('keeps SSH and the addresses Happier already serves open when the firewall is turned on later', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4'), tun42: externalInterface('100.96.0.4') },
            ssh4: 'LISTEN 0 128 0.0.0.0:2222 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n' });
        f.setDocker(publishedCaddy({ '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }], '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }],
            '8080/tcp': [{ HostIp: '100.96.0.4', HostPort: '18080' }] }));
        await turnFirewallOn(f, ['8443'], 0, [{ provider: { kind: 'builtin', id: 'tailscale' }, networkIdentity: 'tailnet', displayName: null,
            dnsName: null, addresses: ['100.96.0.4'], state: 'ready', interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'], magicDnsEnabled: null }]);
        for (const port of [80, 443, 2222, 8443]) expect(f.readTable()).toContain(`tcp dport ${port} accept`);
        expect(f.readTable()).toContain('iifname "tun42" ip saddr 100.96.0.0/16 ip daddr 100.96.0.4 tcp dport 18080 accept');
    });
    it('says which ports it closes, and keeps SSH, a Home opened by address and shares made while it was off', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4'), tun42: externalInterface('100.96.0.4') },
            ssh4: ['0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))', '0.0.0.0:3005 0.0.0.0:* users:(("MainThread",pid=500,fd=3))',
                '100.96.0.4:25432 0.0.0.0:* users:(("docker-proxy",pid=501,fd=3))', '0.0.0.0:9000 0.0.0.0:* users:(("docker-proxy",pid=501,fd=4))',
                '0.0.0.0:6379 0.0.0.0:* users:(("redis-server",pid=502,fd=3))', '127.0.0.1:7000 0.0.0.0:* users:(("redis-server",pid=502,fd=4))']
                .map(line => `LISTEN 0 128 ${line}\n`).join(''),
            // No interface has an IPv6 address, so nobody reaches this one and nothing closes.
            ssh6: 'LISTEN 0 128 [::]:22 [::]:* users:(("sshd",pid=412,fd=4))\n' });
        for (const [pid, program] of [[500, 'happier-server'], [501, 'docker-proxy'], [502, 'redis-server']] as const) {
            await f.fs.mkdir(f.disk(`/proc/${pid}`), { recursive: true });
            await f.fs.symlink(`/usr/bin/${program}`, f.disk(`/proc/${pid}/exe`));
        }
        f.setUdp(['0.0.0.0:41641 0.0.0.0:* users:(("tailscaled",pid=503,fd=3))', '10.10.0.4%ens18:68 0.0.0.0:* users:(("systemd-network",pid=505,fd=3))',
            '0.0.0.0:27015 0.0.0.0:* users:(("srcds",pid=504,fd=3))']
            .map(line => `UNCONN 0 0 ${line}\n`).join(''));
        const release = `/home/me/.happier/servers/home/deployments/${'a'.repeat(64)}--environment-1/releases/deployment-1`;
        daemonDocker = async ({ args }) => ({ code: 0, stderr: '', stdout: args.includes('--all') ? '' : args.includes('ls') ? '"share"\n"other"\n'
            : args.includes('inspect') ? [{ name: '/happier-x-db-1', service: 'db', directory: release,
                ports: { '5432/tcp': [{ HostIp: '100.96.0.4', HostPort: '25432' }] } },
            { name: '/portainer', service: null, directory: null, ports: { '9000/tcp': [{ HostIp: '0.0.0.0', HostPort: '9000' }] } }]
                .map(value => JSON.stringify(value)).join('\n') : '' });
        const network = { provider: { kind: 'builtin' as const, id: 'tailscale' }, networkIdentity: 'tailnet', displayName: 'Tailnet', dnsName: null,
            addresses: ['100.96.0.4'], state: 'ready' as const, interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'], magicDnsEnabled: null };
        const homeUrl = configuration.serverUrl;
        Object.assign(configuration, { serverUrl: 'http://10.10.0.4:3005' });
        try {
            const reviewed = await turnFirewallOn(f, ['8443'], 0, [network as never]);
            expect(reviewed.facts.firewallClosure).toEqual({
                staysOpen: [{ protocol: 'tcp', port: 22, name: 'sshd' }, { protocol: 'tcp', port: 3005, name: 'happier-server' },
                    { protocol: 'tcp', port: 25432, name: 'db' }],
                closes: [{ protocol: 'tcp', port: 6379, name: 'redis-server' }, { protocol: 'tcp', port: 9000, name: 'portainer' },
                    { protocol: 'udp', port: 27015, name: 'srcds' }],
            });
            expect(f.readTable()).toContain('meta nfproto ipv4 tcp dport 3005 accept');
            expect(f.readTable()).toContain('iifname "tun42" ip saddr 100.96.0.0/16 ip daddr 100.96.0.4 tcp dport 25432 accept');
            // With the firewall on, only what gets through now is listed, also a program that listens everywhere for one permitted address.
            expect((await turnFirewallOn(f, ['8443', '9000'], 1, [network as never])).facts.firewallClosure)
                .toEqual({ staysOpen: reviewed.facts.firewallClosure && (reviewed.facts.firewallClosure as { staysOpen: unknown }).staysOpen, closes: [] });
            // The share belongs to its Environment: taking the app away takes it away, and an address keeps the Home open.
            await change(f, 'app-gone', { caddy: https, caddyObservation: { privateNetworks: [] },
                privateWorkloadBindings: { environmentId: 'environment-1', bindings: [] } });
            expect(f.readTable()).not.toContain('25432');
            for (const port of [22, 443, 3005]) expect(f.readTable()).toContain(`tcp dport ${port} accept`);
        } finally { Object.assign(configuration, { serverUrl: homeUrl }); }
    });

    it.each([
        { home: 'a name that leads nowhere from here', serverUrl: 'http://home.invalid:3005', program: 'node', port: 3005 },
        { home: 'a Home this daemon does not use', serverUrl: 'http://127.0.0.1:9', program: 'happier-server', port: 4005 },
    ])('keeps the port of a Home on this computer open at every address: $home', async ({ serverUrl, program, port }) => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4'), tun42: externalInterface('100.96.0.4') },
            // One socket for both families is what a Node server opens.
            ssh6: `LISTEN 0 511 *:${port} *:* users:(("MainThread",pid=500,fd=3))\n` });
        await f.fs.mkdir(f.disk('/proc/500'), { recursive: true });
        await f.fs.symlink(`/usr/bin/${program}`, f.disk('/proc/500/exe'));
        const own = { serverUrl: configuration.serverUrl, apiServerUrl: configuration.apiServerUrl };
        Object.assign(configuration, { serverUrl, apiServerUrl: serverUrl });
        try {
            expect((await turnFirewallOn(f)).facts.firewallClosure).toEqual({ staysOpen: [{ protocol: 'tcp', port, name: program }], closes: [] });
            expect(f.readTable()).toContain(`meta nfproto ipv4 tcp dport ${port} accept`);
            // Another daemon, an address, or a restarting Home does not take it away again.
            Object.assign(configuration, { serverUrl: 'http://127.0.0.1:9', apiServerUrl: 'http://127.0.0.1:9' });
            await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.5') } });
            await turnFirewallOn(f, ['9443'], 1);
            await change(f, 'address', { caddy: https });
            for (const open of [port, 9443, 443]) expect(f.readTable()).toContain(`meta nfproto ipv4 tcp dport ${open} accept`);
        } finally { Object.assign(configuration, own); }
    });

    it('keeps the port of WireGuard open, through which someone may be connected', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4'), wg0: externalInterface('10.66.0.1') } });
        // The kernel holds both ports itself, so neither names a program.
        f.setUdp(['0.0.0.0:51820', '0.0.0.0:8472'].map(local => `UNCONN 0 0 ${local} 0.0.0.0:*\n`).join(''));
        const overlay = { ifname: 'overlay0', linkinfo: { info_kind: 'vxlan', info_data: { id: 1, port: 8472 } } };
        f.setLinks([{ ifname: 'ens18' }, overlay, { ifname: 'wg0', linkinfo: { info_kind: 'wireguard' } }]);
        expect((await turnFirewallOn(f)).facts.firewallClosure).toEqual({
            staysOpen: [{ protocol: 'udp', port: 51820, name: 'WireGuard' }], closes: [{ protocol: 'udp', port: 8472 }] });
        expect(f.readTable()).toContain('meta nfproto ipv4 udp dport 51820 accept');
        expect(f.readTable()).not.toContain('8472');
        // An address and the next review keep it, also while the tunnel is down.
        f.setUdp(''); f.setLinks([]);
        await change(f, 'address', { caddy: https });
        await turnFirewallOn(f, ['9443'], 1);
        for (const port of ['udp dport 51820', 'tcp dport 443', 'tcp dport 9443']) expect(f.readTable()).toContain(`meta nfproto ipv4 ${port} accept`);
    });

    it('does not take Happier\'s own Caddy for a Home that is served elsewhere on the same port', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') },
            ssh4: 'LISTEN 0 4096 0.0.0.0:443 0.0.0.0:* users:(("docker-proxy",pid=501,fd=3))\n' });
        await f.fs.mkdir(f.disk('/proc/501'), { recursive: true });
        await f.fs.symlink('/usr/bin/docker-proxy', f.disk('/proc/501/exe'));
        const servers = { secure: { listen: [':443'], routes: [addressRoute('one.test')] as unknown[] } };
        const caddy = await servingCaddy({ '443/tcp': publicPorts['443/tcp'] }, servers);
        const own = { serverUrl: configuration.serverUrl, apiServerUrl: configuration.apiServerUrl };
        Object.assign(configuration, { serverUrl: 'https://home.invalid', apiServerUrl: 'https://home.invalid' });
        try {
            f.setDocker(caddy.docker);
            await turnFirewallOn(f);
            expect(f.readTable()).toContain('tcp dport 443 accept');
            servers.secure.routes = [seedRoute];
            await change(f, 'last-leaves', { caddy: {}, caddyObservation: { privateNetworks: [] } });
            expect(f.readTable()).not.toContain('tcp dport 443 accept');
        } finally { Object.assign(configuration, own); await caddy.close(); }
    });

    it('lists a port that Docker forwards without a program listening on it', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        f.setDocker(async ({ args }) => ({ code: 0, stderr: '', stdout: args[0] === 'info' ? '{"ID":"engine","OperatingSystem":"Ubuntu"}' : args.includes('--all') ? '' : args.includes('ls') ? '"web"'
            : JSON.stringify({ name: '/web', service: null, directory: null, ports: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8088' }] } }) }));
        expect((await turnFirewallOn(f)).facts.firewallClosure).toEqual({ staysOpen: [], closes: [{ protocol: 'tcp', port: 8088, name: 'web' }] });
    });

    it('undoes turning the firewall on when the Home no longer reaches this computer, and keeps it when it does', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        const { recipePlans, deps } = await reviewFirewall(f);
        const { basis } = recipePlans[0]!.plan;
        const old = 'retained note';
        const path = '/etc/happier/old-note';
        await f.fs.writeFile(f.disk(path), old, { mode: 0o600 });
        const ordinaryPlan = await checkMachineSetupEffectPlan({ basis, backend: f.backend, steps: [{ id: 'old-note', kind: 'file',
            state: 'absent', path, owner: 'root', group: 'root', mode: 0o600,
            expectedContentDigest: createHash('sha256').update(old).digest('hex') }] });
        let states: readonly string[] | undefined;
        const whileStaged: Array<typeof states> = [];
        const apply = (operationId: string, reachable: boolean) => applyMachineSetup({ homeId: 'home', machineId: 'machine',
            requesterAccountId: 'owner', userHomeDirectory: os.root, platform: 'linux', hostEnvironment: {}, isCurrent: async () => true,
            setup: { items: [{ kind: 'softwareRecipe', selection: (recipePlans[0]!.plan.basis as Extract<MachineSetupEffectPlanV1['basis'], { kind: 'setup' }>).selection! }] },
            recipePlans, removalPlans: [{ itemKey: 'old-note', plan: ordinaryPlan }], elevation: deps, readDaemonProof: async () => {
                // The Home is asked while the new rules are in force.
                expect(f.readTable()).toContain('ct state new drop');
                whileStaged.push(states);
                return reachable ? { status: 'ready' } : { status: 'unavailable' };
            },
            environmentIo: { resolveTool: async () => null, run: async () => ({ exitCode: 1, stdout: '' }) },
            operation: { actionRequestId: operationId, signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update({ domainRef }) {
                    if (domainRef?.kind === 'machineSetup') states = domainRef.steps?.map(step => step.state);
                } } } });
        expect(await apply('cut-off', false)).toMatchObject({ ok: false, errorCode: 'required_fact_unavailable',
            details: { status: 'rolledBack', failure: { kind: 'daemon_reachability_unavailable' } } });
        expect(states).toEqual(['succeeded', 'cancelled']);
        expect(f.readTable()).toBeUndefined();
        expect(f.serviceEnabled()).toBe(false);
        await f.fs.writeFile(f.disk(path), old, { mode: 0o600 });
        expect(await apply('reached', true)).toMatchObject({ ok: true });
        expect(states).toEqual(['succeeded', 'succeeded']);
        expect(whileStaged).toEqual([['succeeded', 'running'], ['succeeded', 'running']]);
        expect(f.readTable()).toContain('tcp dport 8443 accept');
    });

    it('returns the receiver host key at its reviewed row after a preceding Firewall recipe commits', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        const { recipePlans, deps } = await reviewFirewall(f);
        const first = recipePlans[0]!;
        if (first.plan.basis.kind !== 'setup' || !first.plan.basis.selection) throw new Error('Expected the Firewall review');
        const hostKeyPath = '/etc/happier/host_ed25519';
        const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
        await f.fs.writeFile(f.disk(`${hostKeyPath}.pub`), `${publicKey} receiver\n`);
        f.setSshHostKeyPath(hostKeyPath);
        const selection = { ref: BACKUP_RECEIVER_RECIPE_REF_V1, inputs: { username: 'archive',
            chrootPath: '/srv/backups', repositoryPath: '/srv/backups/project', endpoint: { host: 'receiver.test', port: 22 } } };
        const steps: MachineRecipeStepV1[] = [{ id: 'receiver-policy', kind: 'file', path: '/etc/happier/receiver.conf',
            owner: 'root', group: 'root', mode: 0o600, content: { kind: 'literal', value: 'receiver policy' },
            probe: { kind: 'sshd', publicHostKeyEvidence: true, contexts: [{ user: 'archive', host: 'sender',
                address: '127.0.0.1', expected: { forcecommand: 'internal-sftp' } }] } }];
        await f.fs.writeFile(f.disk('/etc/happier/receiver.conf'), 'receiver policy', { mode: 0o600 });
        const receiverPlan = await checkMachineSetupEffectPlan({ basis: { ...first.plan.basis, selection }, steps, backend: f.backend });
        const entries = [first, { sourceIndex: 0, itemIndex: 1, plan: receiverPlan }];
        let backupReceivers: ReturnType<typeof projectBackupReceiverPlanResults> = [];
        expect(await applyMachineSetup({ homeId: 'home', machineId: 'machine', requesterAccountId: 'owner',
            userHomeDirectory: os.root, platform: 'linux', hostEnvironment: {}, isCurrent: async () => true,
            setup: { items: [{ kind: 'softwareRecipe', selection: first.plan.basis.selection }, { kind: 'setupRecipe', selection }] },
            recipePlans: entries, elevation: deps, readDaemonProof: async () => ({ status: 'ready' }),
            environmentIo: { resolveTool: async () => null, run: async () => ({ exitCode: 1, stdout: '' }) },
            operation: { actionRequestId: 'firewall-and-receiver', signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
            onSetupApplied: (_plans, result) => {
                backupReceivers = projectBackupReceiverPlanResults({ machineId: 'machine', installationId: deps.installationId,
                    entries, nativeHostKeys: result.sshHostKeys ?? [] });
            },
        })).toMatchObject({ ok: true });
        expect(f.readTable()).toContain('ct state new drop');
        expect(backupReceivers).toMatchObject([{ itemIndex: 1, status: 'ready', hostKey: `receiver.test ${publicKey}` }]);
    });

    it('uses the admitted account to ask the Home to reach the armed creation while the firewall is staged', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        const mounted = await createAdmittedPluginRuntimeFixture({ happyHomeDir: f.disk('/home/runtime'),
            controller: pluginReloadController, runtimeOptions: { pluginIds: [PLUGIN_MANIFEST.id] } });
        const sessions = createTerminalPtySessionManager({ env: {}, config: { bufferMaxBytes: 1000, bufferMaxEvents: 10,
            urlParseBufferLimit: 1000, maxWriteChunkBytes: 1000, defaultCols: 80, defaultRows: 24 } });
        const definition = PLUGIN_MANIFEST.contributes!.machineRecipes!.find(recipe => recipe.id === 'firewall')!;
        const creationSetup = { preset: { id: 'armed-preset', revision: 1, setupRevision: 1 },
            setup: { items: [{ kind: 'softwareRecipe' as const, selection: {
                ref: { pluginId: PLUGIN_MANIFEST.id, recipeId: definition.id, revision: definition.revision },
                inputs: { open: { tcp: ['8443'] } },
            } }] } };
        let reachable = false;
        const callConnectedClientRpc = vi.fn(async <TResult = unknown>() => {
            expect(f.readTable()).toContain('ct state new drop');
            return reachable ? { ok: true as const, result: {} as TResult } : { ok: false as const, error: 'Offline' };
        });
        const host = { getFiniteTerminalSessions: () => sessions, getMachineReachabilitySnapshot: () => undefined,
            captureMachineAdminAccess: () => ({ ...f.deps, readDaemonIdentity: f.deps.observe }),
            callConnectedClientRpc, isMachineControlRegistrationReady: () => reachable };
        const signal = new AbortController().signal;
        const execute = (requestId: string) => finishArmedCreationSetup({ creationSetup, delegation: { presetId: creationSetup.preset.id },
            homeId: 'home', machineId: 'machine', accountId: 'armed-owner', installationId: 'installation', requestId, signal, host });
        try {
            expect(await execute('armed-offline')).toBe('machine_setup_setup_failed');
            expect(f.frames).toContainEqual(expect.objectContaining({ mode: 'apply' }));
            expect(f.readTable()).toBeUndefined();
            reachable = true;
            expect(await execute('armed-ready')).toBeNull();
            expect(f.readTable()).toContain('tcp dport 8443 accept');
            expect(callConnectedClientRpc).toHaveBeenCalledTimes(2);
            expect(callConnectedClientRpc).toHaveBeenLastCalledWith(
                RPC_METHODS.CAPABILITIES_DESCRIBE, {}, { signal, timeoutMs: null, principalAccountId: 'armed-owner' },
            );
        } finally {
            await sessions.dispose();
            await mounted.dispose();
        }
    });

    it('asks for the password once when the firewall comes with something else', async () => {
        const f = await fixture('ask');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        const { recipePlans } = await reviewFirewall(f), { basis } = recipePlans[0]!.plan;
        const other = await checkMachineSetupEffectPlan({ basis, backend: f.backend, steps: [{ id: 'old-note', kind: 'file', state: 'absent',
            path: '/etc/happier/old-note', owner: 'root', group: 'root', mode: 0o600, expectedContentDigest: createHash('sha256').update('old').digest('hex') }] });
        for (const seen of [f.launches, f.authentication]) seen.length = 0;
        let questions = 0;
        expect(await applyMachineSetup({ homeId: 'home', machineId: 'machine', requesterAccountId: 'owner', userHomeDirectory: os.root,
            platform: 'linux', hostEnvironment: {}, isCurrent: async () => true,
            setup: { items: [{ kind: 'softwareRecipe', selection: (basis as Extract<MachineSetupEffectPlanV1['basis'], { kind: 'setup' }>).selection! }] },
            recipePlans, removalPlans: [{ plan: other }] as never, elevation: f.deps, readDaemonProof: async () => ({ status: 'ready' }),
            environmentIo: { resolveTool: async () => null, run: async () => ({ exitCode: 1, stdout: '' }) },
            operation: { actionRequestId: 'both', signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update({ domainRef }) {
                    const task = domainRef?.kind === 'machineSetup' ? domainRef.setupTask : undefined;
                    if (!task?.prompt) return;
                    questions++;
                    setImmediate(() => void getLiveSystemTasksRunnerAdapter().respond({ taskId: task.id,
                        expectedPromptKind: 'sudo.password', answer: { password: 'one-use-password' } }));
                } } } })).toMatchObject({ ok: true });
        expect(f.readTable()).toContain('tcp dport 8443 accept');
        expect(f.authentication).toEqual(['one-use-password\n', 'one-use-password\n']);
        expect(questions).toBe(1);
    });

    it('turns the firewall on after joining a tailnet in the same Setup cut the Home connection', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        const { recipePlans, deps } = await reviewFirewall(f), { basis } = recipePlans[0]!.plan;
        const join = await checkMachineSetupEffectPlan({ basis, backend: f.backend, steps: [{ id: 'old-note', kind: 'file', state: 'absent',
            path: '/etc/happier/old-note', owner: 'root', group: 'root', mode: 0o600, expectedContentDigest: createHash('sha256').update('old').digest('hex') }] });
        let connected = true;
        const overFirstConnection = async <T>(read: () => Promise<T>): Promise<T> => {
            if (!connected) throw new Error('socket has been disconnected');
            return read();
        };
        const { readPolicy, observe, spawn } = deps;
        expect(await applyMachineSetup({ homeId: 'home', machineId: 'machine', requesterAccountId: 'owner', userHomeDirectory: os.root,
            platform: 'linux', hostEnvironment: {}, isCurrent: async () => true,
            setup: { items: [{ kind: 'softwareRecipe', selection: (basis as Extract<MachineSetupEffectPlanV1['basis'], { kind: 'setup' }>).selection! }] },
            recipePlans, removalPlans: [{ plan: join }] as never,
            // Administrator access read over the connection that the join cuts stays unreadable; only a new reading works.
            elevation: { ...deps, readPolicy: () => overFirstConnection(readPolicy), observe: () => overFirstConnection(observe),
                spawn: invocation => {
                    const child = spawn(invocation);
                    void child.settled.then(() => { connected = false; });
                    return child;
                } },
            settleTailnetReconnect: async () => ({ readPolicy, observe }),
            readDaemonProof: async () => ({ status: 'ready' }),
            environmentIo: { resolveTool: async () => null, run: async () => ({ exitCode: 1, stdout: '' }) },
            operation: { actionRequestId: 'join-and-close', signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } })).toMatchObject({ ok: true });
        expect(f.readTable()).toContain('tcp dport 8443 accept');
    });

    it('closes TCP 443 by reapplying the real Firewall recipe with narrower ports', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.0.2.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.0.2.4/24' }],
        } });
        await turnFirewallOn(f, ['22', '443'], 0);
        expect(f.readTable()).toContain('tcp dport 443 accept');
        expect(f.readTable()).toContain('ct original proto-dst 443 accept');
        await turnFirewallOn(f, ['22'], 1);
        expect(f.readTable()).toContain('tcp dport 22 accept');
        expect(f.readTable()).not.toContain('tcp dport 443 accept');
        expect(f.readTable()).not.toContain('ct original proto-dst 443 accept');
        expect(f.readTable()).toContain('ct state new drop');
    });
    it('records first absence, re-applies drifted rules, and removes the installed Firewall recipe', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.0.2.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.0.2.4/24' }],
        } });
        const definition = PLUGIN_MANIFEST.contributes?.machineRecipes?.find(recipe => recipe.id === 'firewall');
        if (!definition) throw new Error('Expected the built-in Firewall recipe');
        const pluginId = PLUGIN_MANIFEST.id;
        const item = { kind: 'softwareRecipe' as const, selection: {
            ref: { pluginId, recipeId: definition.id, revision: definition.revision }, inputs: { open: { tcp: ['443'] } },
        } };
        const sources = [{ kind: 'direct' as const, setup: { items: [item] } }];
        const input = { homeId: 'home', machineId: 'machine', mode: 'effects' as const };
        const options = {
            firewallObservation: { requestId: 'setup-firewall', elevation: () => f.deps },
            readRecipes: async () => [{ id: `${pluginId}/${definition.id}`, pluginId, pluginVersion: PLUGIN_MANIFEST.version, definition }],
            runNative: async (command: MachineSetupNativeCommand) => {
                if (command.executable === '/usr/sbin/nft' && command.args.includes('--version')) {
                    return { code: 0, stdout: 'nftables v1.0.9', stderr: '' };
                }
                return { code: 1, stdout: '', stderr: 'Operation not permitted' };
            },
        };
        expect(await inspectMachineReachabilityNativeFirewall({ machineId: 'machine', requestId: 'network-firewall',
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 } }, f.deps))
            .toMatchObject({ ok: true, facts: { status: 'available', ownedTable: 'absent' } });
        const policy = createEmptyMachineSetupDesiredV1();
        const install = await prepareMachineSetupPlanV1({ ...options, input: { ...input, sources },
            current: { status: 'ready', policy, metadataVersion: 0 } });
        if ('errorCode' in install || !install.recipePlans?.length) throw new Error('Expected a Firewall setup review');
        const itemKey = machineSetupItemKeyV1(item);
        const sourceFacts = observeMachineSetupInitialPresence(sources, install.recipePlans);
        expect(sourceFacts).toMatchObject({ direct: { firstPresence: { [itemKey]: 'absent' } } });
        expect(await runElevatedEffect({ machineId: 'machine', operationId: 'install-firewall',
            effect: { kind: 'setupOperation', plans: install.recipePlans.map(({ plan }) => ({ plan })) } }, f.deps))
            .toMatchObject({ outcome: 'applied' });
        const installed = f.readTable();
        if (!installed) throw new Error('Expected the installed Firewall table');
        expect(installed).toContain('tcp dport 443 accept');
        f.setEffectiveTable(installed.replace('    iifname "lo" accept', '    iifname "lo" accept\n    tcp dport 8081 accept'));
        expect(f.readTable()).toContain('tcp dport 8081 accept');

        const current = { status: 'ready' as const, policy: { ...policy, revision: 1, sources, sourceFacts }, metadataVersion: 1 };
        const reapply = await prepareMachineSetupPlanV1({ ...options, input, current });
        if ('errorCode' in reapply || !reapply.recipePlans?.length) throw new Error('Expected a Firewall re-apply review');
        expect(reapply.recipePlans[0]?.plan.nativeFacts[0]).toMatchObject({ status: 'drifted' });
        expect(await runElevatedEffect({ machineId: 'machine', operationId: 'reapply-firewall',
            effect: { kind: 'setupOperation', plans: reapply.recipePlans.map(({ plan }) => ({ plan })) } }, f.deps))
            .toMatchObject({ outcome: 'applied' });
        expect(f.readTable()).toBe(installed);

        const removal = await prepareMachineSetupPlanV1({ ...options, input: {
            ...input, sources: policy.sources, removeItemKeys: [itemKey],
        }, current });
        expect(removal).toMatchObject({ removalOffers: [{ itemKey, status: 'eligible', selected: true }],
            removalPlans: [{ itemKey, plan: { steps: [{ kind: 'firewall', operation: 'remove' }] } }] });
        if ('errorCode' in removal || !removal.removalPlans?.length) throw new Error('Expected a Firewall removal review');
        expect(await runElevatedEffect({ machineId: 'machine', operationId: 'remove-firewall',
            effect: { kind: 'setupOperation', plans: removal.removalPlans.map(({ plan }) => ({ plan })) } }, f.deps))
            .toMatchObject({ outcome: 'applied' });
        expect(f.readTable()).toBeUndefined();
        expect(f.prompt).not.toHaveBeenCalled();
    });

    it('lets the first Domain through a firewall that is on, without writing a posture, and preserves live SSH in both stages', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
        }, ssh4: 'LISTEN 0 128 10.10.0.4:2222 0.0.0.0:* users:(("sshd",pid=412,fd=4))\n' });
        await turnFirewallOn(f);
        const read = vi.fn(async () => ({ status: 'ready' as const, metadata: { displayName: 'New Machine' }, metadataVersion: 1 }));
        const compareAndSwap = vi.fn(async () => { throw new Error('Domain setup cannot write Machine metadata'); });
        const staged: (string | undefined)[] = [];
        await machineNativeEffectAdmission.run({
            operation: { operationId: 'first-domain', kind: 'deployments.domains.add' },
            keys: [{ kind: 'machineSetup' }],
        }, native => settleMachineCaddyFirewallForHost({
            machineId: 'machine', installationId: 'installation', operationId: native.operation.operationId, native,
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 },
            ...{ port: { read, compareAndSwap } },
            elevation: f.deps,
            readDaemonProof: async () => {
                staged.push(f.readTable());
                return { status: 'ready' };
            },
            caddy: { publicBindings: [{ requirementId: 'https', exposure: 'public', hostAddress: '0.0.0.0',
                hostPort: 443, containerPort: 443, protocol: 'tcp' }] },
        }));
        expect(f.boundaryFailures).toEqual([]);
        expect(read).not.toHaveBeenCalled();
        expect(compareAndSwap).not.toHaveBeenCalled();
        const sshRule = 'ip daddr 10.10.0.4 ip saddr 0.0.0.0/0 tcp dport 2222 accept';
        expect(staged).toEqual([expect.stringContaining(sshRule), expect.stringContaining(sshRule)]);
        expect(f.readTable()).toContain(sshRule);
        expect(f.readTable()).toContain('tcp dport 443 accept');
    });

    it('recognizes Caddy 80 and 443 during a protected Network review without writing rules', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
        } });
        await turnFirewallOn(f);
        await machineNativeEffectAdmission.run({ operation: { operationId: 'domain-before-review', kind: 'deployments.domains.add' },
            keys: [{ kind: 'machineSetup' }] }, native => settleMachineCaddyFirewallForHost({
            machineId: 'machine', installationId: 'installation', operationId: native.operation.operationId, native,
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 }, elevation: f.deps,
            readDaemonProof: async () => ({ status: 'ready' }),
            caddy: { publicBindings: [80, 443].map(port => ({ requirementId: `domain-${port}`, exposure: 'public', hostAddress: '0.0.0.0',
                hostPort: port, containerPort: port, protocol: 'tcp' })) },
        }));
        expect(f.readTable()).toContain('tcp dport 80 accept');
        expect(f.readTable()).toContain('tcp dport 443 accept');
        const container = { Id: 'owned-caddy', Name: '/happier-caddy',
            Config: { Image: nativeCaddyImage, Cmd: ['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json'],
                Labels: { 'dev.happier.machine-setup.recipe': 'caddy@1' } },
            HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Mounts: [], Binds: null,
                PortBindings: Object.fromEntries([80, 443].map(port => [`${port}/tcp`, [{ HostIp: '0.0.0.0', HostPort: String(port) }]])) },
            State: { Running: false }, NetworkSettings: { Networks: {}, Ports: null } };
        f.setDocker(async command => {
            if (command.args[0] === 'container' && command.args[1] === 'ls')
                return { code: 0, stdout: JSON.stringify(container.Id), stderr: '' };
            if (command.args[0] === 'container' && command.args[1] === 'inspect')
                return { code: 0, stdout: JSON.stringify([container]), stderr: '' };
            throw new Error('Network review must not mutate Docker');
        });
        const beforeReview = f.readTable();
        expect(await inspectMachineReachabilityNativeFirewall({ machineId: 'machine', requestId: 'review-domain-firewall',
            caddyObservation: { privateNetworks: [] },
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 } }, f.deps))
            .toMatchObject({ ok: true, facts: { status: 'available', caddy: { status: 'ready' } } });
        expect(f.readTable()).toBe(beforeReview);
    });

    it('retains a workload through the Domain host and its real root CHECK/APPLY reconciliation', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
            tun42: [{ address: '100.96.0.4', netmask: '255.255.0.0', family: 'IPv4',
                mac: '00:00:00:00:00:02', internal: false, cidr: '100.96.0.4/16' }],
        } });
        await turnFirewallOn(f);
        const bindings = { environmentId: 'database-environment', bindings: [{
            exposure: { requirementId: 'postgres', exposure: 'privateNetwork', providerId: 'selected-provider',
                networkIdentity: 'selected-network', hostAddress: '100.96.0.4', hostPort: 25432, containerPort: 5432, protocol: 'tcp' },
            interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'],
        }] };
        const settle = (publication: boolean) => machineNativeEffectAdmission.run({
            operation: { operationId: publication ? 'publish-database' : 'domain-reconcile', kind: 'deployments.domains.add' },
            keys: [{ kind: 'machineSetup' }],
        }, native => settleMachineCaddyFirewallForHost({
            machineId: 'machine', installationId: 'installation', operationId: native.operation.operationId, native,
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 },
            elevation: f.deps,
            readDaemonProof: () => observeOwnDaemonReachability({ custodianAccountId: 'owner', client: {
                isMachineControlRegistrationReady: () => true,
                callConnectedClientRpc: async () => ({ ok: true, result: {} }),
            } }),
            caddy: { publicBindings: [{ requirementId: 'https', exposure: 'public', hostAddress: '0.0.0.0',
                hostPort: 443, containerPort: 443, protocol: 'tcp' }] },
            ...(publication ? { privateWorkloadBindings: MachineFirewallTransitionIntentV1Schema.parse({
                v: 1, kind: 'preserveSsh', caddy: {}, publicSsh: { kind: 'closed' }, privateWorkloadBindings: bindings,
            }).privateWorkloadBindings } : {}),
        }));
        await settle(true);
        await settle(false);
        expect(f.boundaryFailures).toEqual([]);
        expect(f.readTable()).toContain('iifname "tun42" ip saddr 100.96.0.0/16 meta l4proto tcp ct original ip daddr 100.96.0.4 ct original proto-dst 25432 accept');
        expect(f.readTable()).toContain('tcp dport 443 accept');
        expect(f.readTable()).toContain('ct state new ct direction original ct status dnat drop');
    });

    it.each(['ask', 'preauthorized'] as const)('retains Caddy and another workload when withdrawing a publication through the %s protected CHECK', async mode => {
        const f = await fixture(mode);
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
            tun42: [{ address: '100.96.0.4', netmask: '255.255.0.0', family: 'IPv4',
                mac: '00:00:00:00:00:02', internal: false, cidr: '100.96.0.4/16' }],
        } });
        await turnFirewallOn(f);
        const container = { Id: 'owned-caddy', Name: '/happier-caddy',
            Config: { Image: nativeCaddyImage, Cmd: ['caddy', 'run', '--resume', '--config', '/etc/caddy/happier.json'],
                Labels: { 'dev.happier.machine-setup.recipe': 'caddy@1' } },
            HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Mounts: [], Binds: null,
                PortBindings: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '80' }] } },
            State: { Running: false }, NetworkSettings: { Networks: {}, Ports: null } };
        f.setDocker(async command => {
            // Genuine OS boundary: Docker is readable only inside the admitted root invocation.
            if (!f.launches.length) return { code: 1, stdout: '', stderr: 'daemon Docker permission denied' };
            if (command.args[0] === 'container' && command.args[1] === 'ls')
                return { code: 0, stdout: JSON.stringify(container.Id), stderr: '' };
            if (command.args[0] === 'container' && command.args[1] === 'inspect')
                return { code: 0, stdout: JSON.stringify([container]), stderr: '' };
            throw new Error('Protected firewall inventory must not mutate Docker');
        });
        const publication = (environmentId: string, hostPort: number) => MachineFirewallTransitionIntentV1Schema.parse({
            v: 1, kind: 'preserveSsh', caddy: {}, publicSsh: { kind: 'closed' }, privateWorkloadBindings: { environmentId, bindings: [{
                exposure: { requirementId: 'database', exposure: 'privateNetwork', providerId: 'selected-provider',
                    networkIdentity: 'selected-network', hostAddress: '100.96.0.4', hostPort, containerPort: 5432, protocol: 'tcp' },
                interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'],
            }] },
        }).privateWorkloadBindings!;
        const settle = (privateWorkloadBindings: ReturnType<typeof publication>) => machineNativeEffectAdmission.run({
            operation: { operationId: `workload-${privateWorkloadBindings.environmentId}-${privateWorkloadBindings.bindings.length}`, kind: 'deployments.deploy' },
            keys: [{ kind: 'machineSetup' }] }, native => settleMachinePrivateWorkloadFirewallForHost({
            machineId: 'machine', installationId: 'installation', operationId: native.operation.operationId, native,
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 },
            elevation: f.deps, privateNetworks: [], privateWorkloadBindings,
            readDaemonProof: () => observeOwnDaemonReachability({ custodianAccountId: 'owner', client: {
                isMachineControlRegistrationReady: () => true, callConnectedClientRpc: async () => ({ ok: true, result: {} }),
            } }),
        }));
        await settle(publication('retained-environment', 25432));
        await settle(publication('withdrawn-environment', 25433));
        expect(f.readTable()).toContain('tcp dport 25432 accept');
        expect(f.readTable()).toContain('tcp dport 25433 accept');
        await settle({ environmentId: 'withdrawn-environment', bindings: [] });
        expect(f.boundaryFailures).toEqual([]);
        expect(f.launches).toHaveLength(3);
        expect(f.prompt).toHaveBeenCalledTimes(mode === 'ask' ? 3 : 0);
        expect(f.frames.filter(frame => frame && typeof frame === 'object' && 'mode' in frame)
            .map(frame => Reflect.get(frame as object, 'mode'))).toEqual(['check', 'apply', 'check', 'apply', 'check', 'apply']);
        expect(f.readTable()).toContain('tcp dport 80 accept');
        expect(f.readTable()).toContain('tcp dport 25432 accept');
        expect(f.readTable()).toContain('ct original proto-dst 25432 accept');
        expect(f.readTable()).not.toContain('25433');
    });

    it('lets a private workload through a firewall that is on while preserving SSH on 2222 and a public Caddy site on 443', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({
            interfaces: {
                ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                    mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
                tun42: [{ address: '100.96.0.4', netmask: '255.255.0.0', family: 'IPv4',
                    mac: '00:00:00:00:00:02', internal: false, cidr: '100.96.0.4/16' }],
            },
            ssh4: 'LISTEN 0 128 0.0.0.0:2222 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n',
        });
        f.setDocker(publishedCaddy({ '443/tcp': [{ HostIp: '0.0.0.0', HostPort: '443' }] }));
        await turnFirewallOn(f);
        const privateWorkloadBindings = MachineFirewallTransitionIntentV1Schema.parse({
            v: 1, kind: 'preserveSsh', caddy: {}, publicSsh: { kind: 'closed' }, privateWorkloadBindings: {
                environmentId: 'database-env',
                bindings: [{
                    exposure: { requirementId: 'postgres', exposure: 'privateNetwork', providerId: 'selected-provider',
                        networkIdentity: 'selected-network', hostAddress: '100.96.0.4', hostPort: 25432, containerPort: 5432, protocol: 'tcp' },
                    interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'],
                }],
            },
        }).privateWorkloadBindings!;
        await machineNativeEffectAdmission.run({
            operation: { operationId: 'private-workload-2222-443', kind: 'deployments.deploy' },
            keys: [{ kind: 'machineSetup' }],
        }, native => settleMachinePrivateWorkloadFirewallForHost({
            machineId: 'machine', installationId: 'installation', operationId: native.operation.operationId, native,
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 },
            elevation: f.deps, privateNetworks: [], privateWorkloadBindings,
            readDaemonProof: () => observeOwnDaemonReachability({ custodianAccountId: 'owner', client: {
                isMachineControlRegistrationReady: () => true, callConnectedClientRpc: async () => ({ ok: true, result: {} }),
            } }),
        }));
        expect(f.boundaryFailures).toEqual([]);
        const table = f.readTable();
        expect(table).toContain('iifname "ens18" ip saddr 0.0.0.0/0 tcp dport 2222 accept');
        expect(table).not.toContain('tcp dport 22 accept');
        expect(table).toContain('tcp dport 443 accept');
        expect(table).toContain('iifname "tun42" ip saddr 100.96.0.0/16 ip daddr 100.96.0.4 tcp dport 25432 accept');
        expect(table).toContain('ct state new drop');
    });

    it.each(['cannot be read', 'serves nothing'])('keeps an unavailable private-workload Caddy fact as a typed protected CHECK refusal without APPLY while the daemon’s own Docker %s', async own => {
        const f = await fixture('ask');
        if (own === 'serves nothing') daemonDocker = async () => ({ code: 0, stdout: '', stderr: '' });
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') } });
        await turnFirewallOn(f);
        const before = f.readTable();
        f.setDocker(async () => ({ code: null, errorCode: 'ENOENT', stdout: '', stderr: '' }));
        const pending = machineNativeEffectAdmission.run({ operation: { operationId: 'unavailable-private-workload', kind: 'deployments.deploy' },
            keys: [{ kind: 'machineSetup' }] }, native => settleMachinePrivateWorkloadFirewallForHost({
            machineId: 'machine', installationId: 'installation', operationId: native.operation.operationId, native,
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 },
            elevation: f.deps, privateNetworks: [], privateWorkloadBindings: { environmentId: 'environment', bindings: [] },
            readDaemonProof: async () => { throw new Error('No APPLY or daemon ACK before native inventory'); },
        }));
        await expect(pending).rejects.toMatchObject({ code: 'required_fact_unavailable',
            details: { requiredFact: 'caddyContainer', failure: { kind: 'native_check_unavailable',
                reason: 'required_fact_unavailable', requiredFact: 'caddyContainer' }, remedy: expect.any(String) },
            cause: { effectAttempted: false } });
        expect(f.boundaryFailures).toEqual([]);
        expect(f.launches).toHaveLength(1);
        expect(f.frames.map(frame => MachineEffectInternalRequestSchema.parse(frame).mode)).toEqual(['check']);
        expect(f.readTable()).toBe(before);
    });

    it.each(['ask', 'preauthorized'] as const)('inspects native SSH endpoints through the %s root CHECK without APPLY', async mode => {
        const f = await fixture(mode);
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
        }, ssh4: 'LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n' });
        expect(await inspectMachineReachabilityNativeFirewall({ machineId: 'machine', requestId: 'inspect',
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 } }, f.deps)).toEqual({ ok: true, facts: {
            status: 'available', ownedTable: 'absent', externalInterfaces: ['ens18'], privateInterfaces: [],
            retainedSshEndpoints: [{ interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] }],
        } });
        expect(f.launches).toEqual([expect.objectContaining({ executable: 'sudo', args: expect.arrayContaining([mode === 'ask' ? '-S' : '-n', '-u', 'root']) })]);
        expect(f.frames).toEqual([expect.objectContaining({ mode: 'check' })]);
        expect(f.prompt).toHaveBeenCalledTimes(mode === 'ask' ? 1 : 0);
        expect(f.authentication).toEqual(mode === 'ask' ? ['one-use-password\n'] : []);
        expect(f.readTable()).toBeUndefined();
        expect(f.calls.filter(call => call.executable === 'systemctl' && call.args[0] !== 'show'
            || call.args.includes('-f') && !call.args.includes('-c') || call.args[0] === 'delete')).toEqual([]);
    });

    it('retains password attendance recovery when no interactive task is available', async () => {
        const f = await fixture('ask');
        expect(await inspectMachineReachabilityNativeFirewall({ machineId: 'machine', requestId: 'inspect',
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 0 } }, { ...f.deps, prompt: undefined }))
            .toMatchObject({ ok: false, errorCode: 'machine_admin_access_required', details: { elevation: {
                outcome: 'needs_attendance', operationId: 'inspect', prompt: { kind: 'sudo.password', adminUsername: 'operator' },
            } } });
        expect(f.launches).toEqual([]);
    });

    it.each(['preauthorized', 'ask'] as const)('materializes a reviewed SSH change from actual protected facts inside one %s CHECK→APPLY', async mode => {
        const f = await fixture(mode);
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
        }, ssh4: 'LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n'
            + 'LISTEN 0 128 10.10.0.4:2222 0.0.0.0:* users:(("sshd",pid=412,fd=4))\n' });
        const firewallIntent = MachineFirewallTransitionIntentV1Schema.parse({
            v: 1, kind: 'retainSsh',
            caddy: { publicBindings: [{ requirementId: 'https', hostAddress: '0.0.0.0', hostPort: 443,
                protocol: 'tcp', containerPort: 443, exposure: 'public' }] },
            publicSsh: { kind: 'open', port: 22, sourceCidrs: ['198.51.100.0/24'] },
        });
        const basis = { kind: 'setup' as const, machineId: 'machine', desiredRevision: 1 };
        const stages: number[] = [], stageDigests: string[] = [];
        const result = await runElevatedMachineFirewallPlans({ machineId: 'machine', operationId: 'bounded-retain-all',
            basis, firewallIntent,
            async onStage(stage) {
                stages.push(stage.planIndex); stageDigests.push(stage.planDigest);
                expect(await stage.verifyNative()).toBe(true);
                expect(f.readTable()).toContain('tcp dport 2205 accept');
                expect(f.readTable()).toContain('ip daddr 10.10.0.4 ip saddr 0.0.0.0/0 tcp dport 2222 accept');
                if (stage.planIndex === 0) {
                    expect(stage.recovery).toMatchObject({ rules: { kind: 'absent' }, unit: { kind: 'absent' },
                        table: null, boot: { present: false, enabled: false, running: false } });
                    expect(f.readTable()).not.toContain('tcp dport 22 accept');
                    return 'continue';
                }
                expect(f.readTable()).toContain('ip saddr 198.51.100.0/24 tcp dport 22 accept');
                return 'commit';
            },
        }, f.deps);
        expect(f.boundaryFailures).toEqual([]);
        expect(f.calls.some(command => command.executable === 'ss')).toBe(true);
        expect(f.events[0]).toBe(mode === 'ask' ? 'prompt' : 'native');
        expect(f.launches).toHaveLength(1);
        expect(f.prompt).toHaveBeenCalledTimes(mode === 'ask' ? 1 : 0);
        expect(f.authentication).toEqual(mode === 'ask' ? ['one-use-password\n'] : []);
        expect(f.verifyCurrent).toHaveBeenCalledTimes(1);
        expect(MachineElevatedResultV1Schema.parse(result)).toEqual(result);
        expect(result.outcome).toBe('applied');
        expect(stages).toEqual([0, 1]);
        expect(f.frames.filter(frame => frame && typeof frame === 'object' && 'mode' in frame)
            .map(frame => Reflect.get(frame as object, 'mode'))).toEqual(['check', 'apply']);
        expect(MachineEffectInternalRequestSchema.parse(f.frames[0])).toMatchObject({ mode: 'check', basis, firewallIntent });
        const applied = MachineEffectInternalRequestSchema.parse(f.frames[1]);
        if (applied.mode !== 'apply' || !('plans' in applied)) throw new Error('Expected actual root-materialized plans');
        expect(applied.plans).toHaveLength(2);
        expect(applied.plans.map(entry => entry.plan.planDigest)).toEqual(stageDigests);
        const final = applied.plans[1]!.plan.steps[0]!;
        if (final.kind !== 'firewall') throw new Error('Expected native firewall program');
        expect(f.readTable()).toBe(final.rules);
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(final.rules);
    });

    it('preserves the missing retained SSH policy as a CHECK refusal before any APPLY', async () => {
        const f = await fixture('preauthorized');
        const initial: MachineRecipeStepV1 = { id: 'existing-firewall', kind: 'firewall',
            rules: 'table inet happier\ndelete table inet happier\ntable inet happier {\n chain input {\n type filter hook input priority -10; policy accept;\n ct state new drop\n }\n}\n' };
        await f.backend.apply(initial);
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
        }, ssh4: 'LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n' });
        // The OS command boundary cannot read the retained table's JSON policy.
        // Keep the real native observer, root CHECK and elevation settlement.
        f.setNativePolicy(null);
        const firewallIntent = MachineFirewallTransitionIntentV1Schema.parse({
            v: 1, kind: 'retainSsh', publicSsh: { kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0'] }, caddy: {},
        });
        const onStage = vi.fn(async () => 'commit' as const);
        const result = await runElevatedMachineFirewallPlans({ machineId: 'machine', operationId: 'missing-ssh-policy',
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 1 }, firewallIntent, onStage,
        }, f.deps);
        expect(f.boundaryFailures).toEqual([]);
        expect(result).toMatchObject({ outcome: 'not_applied', reasonCode: 'native_check_unavailable',
            failure: { kind: 'native_check_unavailable', reason: 'required_fact_unavailable', requiredFact: 'retainedSshPolicy' } });
        expect(MachineElevatedResultV1Schema.parse(result)).toEqual(result);
        expect(onStage).not.toHaveBeenCalled();
        expect(f.frames.filter(frame => frame && typeof frame === 'object' && 'mode' in frame)
            .map(frame => Reflect.get(frame as object, 'mode'))).toEqual(['check']);
        expect(f.readTable()).toBe(initial.rules);
    });

    it('opens TCP 22 through the Setup Firewall review after Network closes public SSH', async () => {
        const f = await fixture('preauthorized');
        await f.setFirewallFacts({ interfaces: { ens18: externalInterface('10.10.0.4') },
            ssh4: 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n' });
        await turnFirewallOn(f, ['18089']);
        expect(f.readTable()).toContain('tcp dport 22 accept');
        const savedPublicSsh = { kind: 'closed' } as const;
        const closed = await runElevatedMachineFirewallPlans({
            machineId: 'machine', operationId: 'close-public-ssh',
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 1 },
            firewallIntent: MachineFirewallTransitionIntentV1Schema.parse({
                v: 1, kind: 'retainSsh', caddy: {}, publicSsh: savedPublicSsh,
            }),
            onStage: async ({ planIndex }) => planIndex === 0 ? 'continue' : 'commit',
        }, f.deps);
        expect(closed, JSON.stringify(closed)).toMatchObject({ outcome: 'applied' });
        expect(f.readTable()).not.toContain('tcp dport 22 accept');

        const { recipePlans, deps } = await reviewFirewall(f, ['18089', '22'], 1);
        const { basis } = recipePlans[0]!.plan;
        if (basis.kind !== 'setup' || !basis.selection) throw new Error('Expected the Firewall review');
        const reopened = await applyMachineSetup({ homeId: 'home', machineId: 'machine', requesterAccountId: 'owner',
            userHomeDirectory: os.root, platform: 'linux', hostEnvironment: {}, isCurrent: async () => true,
            setup: { items: [{ kind: 'softwareRecipe', selection: basis.selection }] },
            recipePlans, elevation: deps, readDaemonProof: async () => ({ status: 'ready' }),
            environmentIo: { resolveTool: async () => null, run: async () => ({ exitCode: 1, stdout: '' }) },
            operation: { actionRequestId: 'reopen-in-setup', signal: new AbortController().signal,
                operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } } });
        expect(reopened, JSON.stringify(reopened)).toMatchObject({ ok: true });
        expect(f.readTable()).toContain('tcp dport 22 accept');
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(f.readTable());
    });

    it('requires a fresh review before APPLY when reviewed service ingress overlaps actual protected SSH', async () => {
        const f = await fixture('ask');
        await f.setFirewallFacts({ interfaces: {
            ens18: [{ address: '10.10.0.4', netmask: '255.255.255.0', family: 'IPv4',
                mac: '00:00:00:00:00:01', internal: false, cidr: '10.10.0.4/24' }],
        }, ssh4: 'LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n' });
        const firewallIntent = MachineFirewallTransitionIntentV1Schema.parse({
            v: 1, kind: 'retainSsh', publicSsh: { kind: 'closed' },
            caddy: { publicBindings: [{
                requirementId: 'https', hostAddress: '0.0.0.0', hostPort: 2205,
                protocol: 'tcp', containerPort: 443, exposure: 'public',
            }] },
        });
        const onStage = vi.fn(async () => 'commit' as const);
        const result = await runElevatedMachineFirewallPlans({ machineId: 'machine', operationId: 'bounded-drift',
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 1 }, firewallIntent, onStage,
        }, f.deps);
        expect(f.boundaryFailures).toEqual([]);
        expect(MachineElevatedResultV1Schema.parse(result)).toEqual(result);
        expect(f.calls.some(command => command.executable === 'ss')).toBe(true);
        expect(f.calls.some(command => command.executable === '/usr/sbin/nft' && command.args.includes('-f'))).toBe(false);
        expect(f.readTable()).toBeUndefined();
        expect(await f.fs.lstat(f.disk(rulesPath)).then(() => true, () => false)).toBe(false);
        expect(onStage).not.toHaveBeenCalled();
        expect(f.frames.filter(frame => frame && typeof frame === 'object' && 'mode' in frame)
            .map(frame => Reflect.get(frame as object, 'mode'))).toEqual(['check']);
        expect(f.events[0]).toBe('prompt');
        expect(f.launches).toHaveLength(1);
        expect(f.prompt).toHaveBeenCalledTimes(1);
        expect(f.authentication).toEqual(['one-use-password\n']);
        expect(f.verifyCurrent).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ outcome: 'not_applied', reasonCode: 'plan_stale' });
    });

    it.each([
        { decision: 'undo', mode: 'preauthorized', retained: false },
        { decision: 'commit', mode: 'ask', retained: false },
        { decision: 'cancel', mode: 'ask', retained: false },
        { decision: 'commit', mode: 'ask', retained: true },
    ] as const)('holds original undo across A and FINAL in one $mode CHECK→APPLY, with $decision at the final verification boundary (retained=$retained)', async ({ decision, mode, retained }) => {
        const f = await fixture(mode, decision === 'cancel');
        const originalStep = { id: 'owned-firewall', kind: 'firewall', rules: `table inet happier
delete table inet happier
table inet happier {
  chain input {
    type filter hook input priority filter - 10; policy accept;
    ct state established,related accept
    iifname "lo" accept
    iifname "ens18" tcp dport 22 accept
    iifname "ens18" ct state new drop
  }
}
` } satisfies MachineRecipeStepV1;
        await f.backend.apply(originalStep);
        const originalBytes = await f.fs.readFile(f.disk(rulesPath), 'utf8');
        const originalUnit = await f.fs.readFile(f.disk(unitPath), 'utf8');
        const originalTable = f.readTable();
        const first = { ...originalStep, rules: originalStep.rules.replace('    iifname "ens18" ct state new drop',
            '    iifname "ens18" ip daddr 203.0.113.2 tcp dport 443 accept\n    iifname "ens18" ct state new drop') };
        const final = { ...first, rules: first.rules.replace('    iifname "ens18" tcp dport 22 accept\n', '') };
        const basis = { kind: 'setup' as const, machineId: 'machine', desiredRevision: 1 };
        const currentPlans = await Promise.all([first, final].map(async step => {
            const plan = await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend });
            return { plan };
        }));
        const plans = retained ? currentPlans.map(({ plan }) => ({ plan: retainedPlan(plan) })) : currentPlans;
        const admittedDigests = plans.map(entry => entry.plan.planDigest);
        if (retained) expect(admittedDigests).not.toEqual(currentPlans.map(entry => entry.plan.planDigest));
        expect(plans.map(entry => entry.plan.nativeFacts.map(fact => fact.status))).toEqual([['drifted'], ['drifted']]);
        const controller = new AbortController(), stages: number[] = [];
        const recovery: unknown[] = [], stageAuthorityReads: number[] = [];
        let closedPosture = false;
        const releaseFirst = createDeferred();
        let probes = 0;
        if (retained) f.holdFirewallProbe(async () => { if (++probes === 1) await releaseFirst.promise; });
        const pending = runElevatedMachineFirewallPlans({ machineId: 'machine', operationId: 'operation', plans,
            signal: controller.signal,
            async onStage(stage) {
                const authorityReads = f.verifyCurrent.mock.calls.length;
                stages.push(stage.planIndex);
                recovery.push(Reflect.get(stage, 'recovery'));
                expect(await stage.verifyNative()).toBe(true);
                stageAuthorityReads.push(f.verifyCurrent.mock.calls.length - authorityReads);
                expect(f.readTable()).toContain('ip daddr 203.0.113.2 tcp dport 443 accept');
                if (stage.planIndex === 0) { expect(f.readTable()).toContain('tcp dport 22 accept'); return 'continue'; }
                expect(f.readTable()).not.toContain('tcp dport 22 accept');
                if (decision === 'cancel') controller.abort();
                if (decision === 'commit') closedPosture = true; // simulated P21 CAS boundary; P21 owns its actual persistence integration
                return decision === 'commit' ? 'commit' : 'undo';
            },
        }, f.deps);
        if (retained) {
            try {
                await expect.poll(() => probes).toBe(2);
                expect(stages).toEqual([]);
            } finally {
                releaseFirst.resolve();
                await pending;
            }
        }
        const result = await pending;
        expect(f.boundaryFailures).toEqual([]);
        if (decision === 'cancel') expect(f.lateProgressAfterCancel()).toBe(true);
        expect(MachineElevatedResultV1Schema.parse(result)).toEqual(result);
        expect(stages).toEqual([0, 1]);
        expect(recovery).toMatchObject([
            { rules: { kind: 'file', content: originalBytes }, unit: { kind: 'file', content: originalUnit },
                table: originalTable, boot: { present: true, enabled: true, running: true } },
            { rules: { kind: 'file', content: first.rules }, unit: { kind: 'file', content: originalUnit },
                table: first.rules, boot: { present: true, enabled: true, running: true } },
        ]);
        expect(stageAuthorityReads).toEqual([0, 0]);
        expect(f.verifyCurrent).toHaveBeenCalledTimes(1);
        expect(f.launches).toHaveLength(1);
        expect(plans.map(entry => entry.plan.planDigest)).toEqual(admittedDigests);
        expect(f.frames.filter(frame => frame && typeof frame === 'object' && 'mode' in frame)
            .map(frame => Reflect.get(frame as object, 'mode'))).toEqual(['check', 'apply']);
        expect(f.authentication).toEqual(mode === 'ask' ? ['one-use-password\n'] : []);
        expect(f.prompt).toHaveBeenCalledTimes(mode === 'ask' ? 1 : 0);
        expect(closedPosture).toBe(decision === 'commit');
        if (decision === 'commit') expect(result.outcome).toBe('applied');
        else {
            expect(result).toMatchObject({ outcome: 'not_applied', reasonCode: 'cancelled',
                restoration: { status: 'verified', recovery: recovery[0] } });
            expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(originalBytes);
            expect(f.readTable()).toContain('tcp dport 22 accept');
        }
    });

    it('rejects modified retained firewall intent before root CHECK reads native facts', async () => {
        const f = await fixture('ask');
        const step = { id: 'owned-firewall', kind: 'firewall', rules: `table inet happier
delete table inet happier
table inet happier {
  chain input {
    type filter hook input priority filter - 10; policy accept;
    tcp dport 22 accept
    ct state new drop
  }
}
` } satisfies MachineRecipeStepV1;
        const plan = retainedPlan(await checkMachineSetupEffectPlan({
            basis: { kind: 'setup', machineId: 'machine', desiredRevision: 1 }, steps: [step], backend: f.backend,
        }));
        expect(plan.nativeFacts[0]?.status).toBe('drifted');
        const nativeReads = f.calls.length;
        const onStage = vi.fn(async () => 'commit' as const);
        const result = await runElevatedMachineFirewallPlans({ machineId: 'machine', operationId: 'changed-retained',
            plans: [{ plan: { ...plan, steps: [{ ...step, rules: step.rules.replace('dport 22', 'dport 2205') }] } }], onStage,
        }, f.deps);
        expect(f.boundaryFailures).toEqual([]);
        expect(MachineElevatedResultV1Schema.parse(result)).toEqual(result);
        expect(result).toEqual({ outcome: 'not_applied', reasonCode: 'plan_stale' });
        expect(f.calls.slice(nativeReads)).toEqual([]);
        expect(onStage).not.toHaveBeenCalled();
        expect(f.frames.filter(frame => frame && typeof frame === 'object' && 'mode' in frame)
            .map(frame => Reflect.get(frame as object, 'mode'))).toEqual(['check']);
        expect(f.launches).toHaveLength(1);
        expect(f.verifyCurrent).toHaveBeenCalledTimes(1);
    });
});

