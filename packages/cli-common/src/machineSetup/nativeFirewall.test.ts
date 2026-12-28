import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MachineRecipeStepV1Schema, MachineRecipeFirewallStepV1Schema, MachineFirewallTransitionIntentV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { MachineReachabilityInspectResultV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import { applyMachineSetupEffectPlan, applyMachineSetupEffectPlans, checkMachineSetupEffectPlan,
    createMachineFirewallTransitionObservationStepV1, readMachineFirewallTransitionFactsV1,
    materializeMachineFirewallTransitionV1, readMachineSetupInitialPresenceV1, type MachineSetupStepObservationV1 } from './index.js';
import { MachineFirewallRecoveryV1Schema } from '@happier-dev/protocol/machines/adminAccessV1';
import { MachineEffectInternalRecordSchema } from './effectInternalProtocol.js';
import { createMachineSetupNativeBackend, type MachineSetupNativeCommand } from './nativeBackend.js';
import { renderMachineFirewallOpenPortsV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';

// Only OS boundaries are substituted. Bytes, inode identity, chmod, staging,
// rename and the complete typed interpreter remain real.
const os = vi.hoisted(() => ({ root: '', owners: new Map<number, { uid: number; gid: number }>(),
    interfaces: {} as NodeJS.Dict<NetworkInterfaceInfo[]> }));
vi.mock('node:os', async importOriginal => ({
    ...await importOriginal<typeof import('node:os')>(), networkInterfaces: () => os.interfaces,
}));
vi.mock('node:fs/promises', async importOriginal => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    const path = (value: import('node:fs').PathLike) => typeof value === 'string' && value.startsWith('/')
        && !value.startsWith(os.root + '/') && value !== os.root ? join(os.root, value) : value;
    return { ...fs,
        async lstat(value: import('node:fs').PathLike) {
            const stat = await fs.lstat(path(value));
            const owner = os.owners.get(stat.ino) ?? (stat.isDirectory() ? { uid: 0, gid: 0 } : { uid: 1001, gid: 1001 });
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
        unlink: (value: import('node:fs').PathLike) => fs.unlink(path(value)),
    };
});

const rulesPath = '/etc/happier/firewall/rules.nft';
const unitPath = '/etc/systemd/system/happier-firewall.service';
const rules = 'table inet happier\ndelete table inet happier\ntable inet happier {\n  chain input {\n    type filter hook input priority filter - 10; policy accept;\n    ct state established,related accept\n    iifname "lo" accept\n    ct state new drop\n  }\n  chain forward {\n    type filter hook forward priority filter - 10; policy accept;\n    ct state established,related accept\n    ct direction original ct state new drop\n  }\n}\n';
const driftedRules = rules.replace('    iifname "lo" accept', '    iifname "lo" accept\n    tcp dport 8081 accept');
const basis = { kind: 'bootstrap' as const, managedId: 'managed', operationId: 'operation', admittedInputDigest: 'a'.repeat(64) };
const roots: string[] = [];

it('keeps the Firewall removable when changed ports replace the item that first turned it on', async () => {
    const f = await fixture();
    const check = () => checkMachineSetupEffectPlan({ basis, steps: [f.step], backend: f.backend });
    expect(readMachineSetupInitialPresenceV1(await check())).toBe('absent');
    await f.backend.apply(f.step);
    expect(readMachineSetupInitialPresenceV1(await check())).toBe('absent');
    await f.fs.unlink(f.disk(rulesPath));
    expect(readMachineSetupInitialPresenceV1(await check())).toBeUndefined();
});

it('re-applies reviewed Firewall rules over live drift only while recipe custody is intact', async () => {
    const f = await fixture();
    const check = () => checkMachineSetupEffectPlan({ basis, steps: [f.step], backend: f.backend });
    await f.backend.apply(f.step);
    expect((await check()).nativeFacts[0]?.status).toBe('satisfied');

    f.setEffectiveTable(driftedRules);
    const plan = await check();
    expect(plan.nativeFacts[0]?.status).toBe('drifted');
    await expect(applyMachineSetupEffectPlans({ plans: [{ plan }], backend: f.backend }))
        .resolves.toMatchObject({ status: 'applied', completedStepIds: [f.step.id] });
    expect(f.readEffectiveTable()).toBe(rules);
    expect((await check()).nativeFacts[0]?.status).toBe('satisfied');

    f.setEffectiveTable(driftedRules);
    await f.fs.unlink(f.disk(rulesPath));
    expect((await check()).nativeFacts[0]).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    await expect(applyMachineSetupEffectPlans({ plans: [{ plan }], backend: f.backend }))
        .resolves.toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    expect(f.readEffectiveTable()).toBe(driftedRules);
});

it('removes the reviewed Firewall table, rules and boot unit through the native Setup effect', async () => {
    const f = await fixture();
    await f.backend.apply(f.step);
    const removal = { ...f.step, operation: 'remove' as const };
    const plan = await checkMachineSetupEffectPlan({ basis, steps: [removal], backend: f.backend });
    expect(plan.nativeFacts[0]?.status).toBe('drifted');
    const staged = await stage(f, removal);
    expect(await staged.verify()).toBe(true);
    await staged.undo();
    expect(f.readEffectiveTable()).toContain('table inet happier');
    expect(await applyMachineSetupEffectPlans({ plans: [{ plan }], backend: f.backend })).toMatchObject({ status: 'applied' });
    expect(f.readEffectiveTable()).toBeUndefined();
    expect((await checkMachineSetupEffectPlan({ basis, steps: [removal], backend: f.backend })).nativeFacts[0]?.status).toBe('satisfied');
});

it('removes a recipe after its installed rules compose retained SSH permits', async () => {
    const f = await fixture();
    await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    const recipe = { ...f.step, id: 'owned-firewall', ...renderMachineFirewallOpenPortsV1({ tcp: ['443'] }) };
    await f.backend.apply(recipe);
    expect(f.readEffectiveTable()).toContain('tcp dport 2205 accept');
    const removal = { ...recipe, operation: 'remove' as const };
    const plan = await checkMachineSetupEffectPlan({ basis, steps: [removal], backend: f.backend });
    expect(await applyMachineSetupEffectPlans({ plans: [{ plan }], backend: f.backend })).toMatchObject({ status: 'applied' });
    expect(f.readEffectiveTable()).toBeUndefined();
});

it('refuses undeclared public Caddy permits when observation finds no bindings', async () => {
    const f = await fixture();
    const { renderNativeFirewallTransitionStep } = await import('./nativeFirewallTransition.js');
    const installed = renderNativeFirewallTransitionStep({ publicBindings: [80, 443].map(hostPort => ({
        requirementId: `foreign-${hostPort}`, protocol: 'tcp' as const, hostAddress: '0.0.0.0', hostPort, exposure: 'public' as const,
    })) }, [], []);
    // A pre-declaration table has no persisted Caddy ownership evidence.
    const unknownRules = installed.rules.split('\n').filter(line => !line.trimStart().startsWith('# happier-caddy')).join('\n');
    await f.backend.apply({ ...f.step, rules: unknownRules });
    const step = createMachineFirewallTransitionObservationStepV1({ caddy: {}, caddyObservation: { privateNetworks: [] } });
    const observed = await f.backend.observe(step);
    expect(readMachineFirewallTransitionFactsV1(observed)).toMatchObject({ status: 'unavailable', requiredFact: 'unrepresentedFirewallPermits' });
    expect(f.readEffectiveTable()).toBe(unknownRules);
});

it('refuses removal when the installed Firewall no longer matches the recipe', async () => {
    const f = await fixture();
    const newer = f.step.rules.replace('    iifname "lo" accept', '    iifname "lo" accept\n    tcp dport 443 accept');
    await f.backend.apply({ ...f.step, rules: newer });
    const removal = { ...f.step, operation: 'remove' as const };
    const plan = await checkMachineSetupEffectPlan({ basis, steps: [removal], backend: f.backend });
    expect(await applyMachineSetupEffectPlans({ plans: [{ plan }], backend: f.backend }))
        .toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
    expect(f.readEffectiveTable()).toContain('tcp dport 443 accept');
});

function nativeInterface(address: string): NetworkInterfaceInfo {
    const common = { address, netmask: address.includes(':') ? 'ffff:ffff:ffff:ffff::' : '255.255.255.0',
        mac: '00:11:22:33:44:55', internal: false, cidr: null };
    return address.includes(':') ? { ...common, family: 'IPv6', scopeid: 0 } : { ...common, family: 'IPv4' };
}
afterEach(async () => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
    os.root = ''; os.owners.clear(); os.interfaces = {};
});

async function fixture(listing?: Readonly<{ symbolic: string; numeric: string }>, canonicalize = (table: string) => table) {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    os.root = await fs.mkdtemp(join(tmpdir(), 'happier-firewall-')); roots.push(os.root);
    const disk = (path: string) => path.startsWith(os.root + '/') ? path : join(os.root, path);
    for (const path of ['/etc/happier/firewall', '/etc/systemd/system', '/usr/sbin', '/proc/1']) await fs.mkdir(disk(path), { recursive: true, mode: 0o755 });
    const rootFile = async (path: string, bytes: string, mode: number) => {
        await fs.writeFile(disk(path), bytes, { mode });
        os.owners.set((await fs.lstat(disk(path))).ino, { uid: 0, gid: 0 });
    };
    await rootFile('/usr/sbin/nft', 'system executable fixture', 0o755);
    await rootFile('/proc/1/comm', 'systemd\n', 0o644);
    let nftAvailable = true, validate = true, bootVerification = true, active = false, enabled = false, table: string | undefined;
    let routes4: unknown = [{ dst: 'default', dev: 'ens18', gateway: '10.10.0.1' }], routes6: unknown = [];
    os.interfaces = { ens18: [nativeInterface('10.10.0.4')], tun42: [nativeInterface('100.96.0.4')] };
    let udp4 = '', udp6 = '', connected = '';
    let listeners4 = '', listeners6 = '', networkReadable = true, nativePolicy: unknown;
    // Model nft JSON readback of generated SSH rules after each staged write.
    // Explicit native-policy fixtures below still supply unsupported/set forms.
    const installedSshPolicy = () => ({ nftables: [
        { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'accept' } },
        ...(table ?? '').split('\n').flatMap(line => {
            const ssh = /^\s*iifname "([^"]+)" (?:(ip6?) daddr ([\da-fA-F:.]+) )?(ip6?) saddr ([\da-fA-F:./]+) tcp dport (\d+) accept\s*$/.exec(line);
            if (!ssh) return [];
            const [, device, destinationProtocol, destination, protocol, source, port] = ssh;
            const [addr, length] = source!.split('/');
            const expr = [
                { match: { op: '==', left: { meta: { key: 'iifname' } }, right: device } },
                ...(destination ? [{ match: { op: '==', left: { payload: { protocol: destinationProtocol, field: 'daddr' } }, right: destination } }] : []),
                { match: { op: '==', left: { payload: { protocol, field: 'saddr' } },
                    right: { prefix: { addr, len: Number(length ?? (protocol === 'ip' ? 32 : 128)) } } } },
                { match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: Number(port) } },
                { accept: null },
            ];
            return [{ rule: { family: 'inet', table: 'happier', chain: 'input', expr } }];
        }),
        { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
            { match: { op: '==', left: { ct: { key: 'state' } }, right: 'new' } }, { drop: null },
        ] } },
    ] });
    let socketUnits = '', socketServiceExecutable = '/usr/sbin/sshd', socketUnitsReadable = true, perConnection = false;
    const calls: MachineSetupNativeCommand[] = [];
    const backend = createMachineSetupNativeBackend({ run: async command => {
        calls.push(command);
        const args = command.args;
        if (command.executable === 'docker' && args[0] === 'container' && args[1] === 'ls') {
            return { code: 0, stdout: '', stderr: '' };
        }
        if (command.executable === 'getent') return { code: 0, stdout: args.includes('passwd') ? 'root:x:0:0::/root:/bin/sh\n' : 'root:x:0:\n', stderr: '' };
        if (command.executable === 'ip' || command.executable === 'ss') {
            if (!networkReadable) return { code: 1, stdout: '', stderr: 'kernel observation unavailable' };
            if (command.executable === 'ip') return { code: 0,
                stdout: JSON.stringify(args.includes('-6') ? routes6 : routes4), stderr: '' };
            if (args.includes('established')) return { code: 0, stdout: connected, stderr: '' };
            return { code: 0, stdout: args.some(arg => arg.includes('lun')) ? args.includes('-6') ? udp6 : udp4 : args.includes('-6') ? listeners6 : listeners4, stderr: '' };
        }
        if (command.executable === '/usr/sbin/nft') {
            if (!nftAvailable) return { code: null, stdout: '', stderr: '', errorCode: 'ENOENT' };
            if (args.includes('--version')) return { code: 0, stdout: 'nftables v1.0.9\n', stderr: '' };
            if (args.includes('-c')) return { code: validate ? 0 : 1, stdout: '', stderr: '' };
            if (args.includes('-j') && args.includes('tables')) return { code: 0, stdout: JSON.stringify({ nftables: table ? [{ table: { family: 'inet', name: 'happier' } }] : [] }), stderr: '' };
            if (args.includes('-j') && args.includes('table')) return { code: table ? 0 : 1, stdout: JSON.stringify(nativePolicy ?? installedSshPolicy()), stderr: '' };
            if (args.includes('list')) return { code: table ? 0 : 1,
                stdout: table && listing ? args.includes('-nn') ? listing.numeric : listing.symbolic : canonicalize(table ?? ''), stderr: '' };
            if (args[0] === '-f' && args[1] === '-') {
                if (!command.inputBytes) throw new Error('Missing nftables transaction on stdin');
                table = Buffer.from(command.inputBytes).toString('utf8');
                return { code: 0, stdout: '', stderr: '' };
            }
            if (args.includes('-f')) { table = await fs.readFile(disk(args[args.indexOf('-f') + 1]!), 'utf8'); return { code: 0, stdout: '', stderr: '' }; }
            if (args[0] === 'delete') { table = undefined; return { code: 0, stdout: '', stderr: '' }; }
        }
        if (command.executable === 'systemctl') {
            if (args[0] === 'list-sockets') return { code: socketUnitsReadable ? 0 : 1, stdout: socketUnits, stderr: '' };
            // systemd shows a template's command only for an instance of it, and nothing for an unknown unit.
            if (args[0] === 'show' && args.includes('--property=ExecStart')) return { code: 0,
                stdout: perConnection !== /^remote-login@.+\.service$/.test(args.at(-1)!) ? '' : `ExecStart={ path=${socketServiceExecutable} ; argv[]=${socketServiceExecutable} -D ; ignore_errors=no ; pid=0 ; code=(null) ; status=0/0 }\n`, stderr: '' };
            if (args[0] === 'show') {
                const present = await fs.lstat(disk(unitPath)).then(() => true, () => false);
                return { code: 0, stdout: `LoadState=${present ? 'loaded' : 'not-found'}\nUnitFileState=${enabled && bootVerification ? 'enabled' : 'disabled'}\nActiveState=${active ? 'active' : 'inactive'}\n`, stderr: '' };
            }
            if (args[0] === 'enable') enabled = true;
            else if (args[0] === 'disable') enabled = false;
            else if (args[0] === 'start' || args[0] === 'restart') active = true;
            else if (args[0] === 'stop') active = false;
            else if (args[0] !== 'daemon-reload') throw new Error('Unexpected systemd boundary');
            return { code: 0, stdout: '', stderr: '' };
        }
        throw new Error(`Unexpected native boundary ${command.executable}`);
    } });
    const step = MachineRecipeFirewallStepV1Schema.parse({ id: 'firewall', kind: 'firewall', rules });
    return { fs, disk, backend, step, calls, rootFile, readEffectiveTable: () => table,
        setEffectiveTable(value: string) { table = value; },
        setNetwork(value: { routes4?: unknown; routes6?: unknown; interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]> }) {
            if ('routes4' in value) routes4 = value.routes4;
            if ('routes6' in value) routes6 = value.routes6;
            if (value.interfaces) os.interfaces = value.interfaces;
        },
        async listenSsh(ipv4: string, ipv6 = '', uid = 0) {
            await fs.mkdir(disk('/proc/412'), { recursive: true, mode: 0o755 });
            await rootFile('/usr/sbin/sshd', 'system sshd executable fixture', 0o755);
            for (const path of ['/proc/412/status', '/proc/412/exe']) await fs.rm(disk(path), { force: true });
            await rootFile('/proc/412/status', `Name:\tsshd\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\n`, 0o444);
            await fs.symlink('/usr/sbin/sshd', disk('/proc/412/exe'));
            listeners4 = ipv4; listeners6 = ipv6;
        },
        async listenNonSsh(ipv4: string, ipv6 = '') {
            await fs.mkdir(disk('/proc/413'), { recursive: true, mode: 0o755 });
            await rootFile('/usr/sbin/service-proxy', 'non-SSH native service fixture', 0o755);
            await fs.symlink('/usr/sbin/service-proxy', disk('/proc/413/exe'));
            listeners4 = ipv4; listeners6 = ipv6;
        },
        async listenSocketSsh(executable = '/usr/sbin/sshd', readable = true, port = 2205) {
            await fs.mkdir(disk('/usr/lib/systemd'), { recursive: true, mode: 0o755 });
            await rootFile('/usr/lib/systemd/systemd', 'system socket manager fixture', 0o755);
            await fs.symlink('/usr/lib/systemd/systemd', disk('/proc/1/exe'));
            await rootFile(executable, 'native socket service fixture', 0o755);
            socketServiceExecutable = executable; socketUnitsReadable = readable;
            listeners4 = `LISTEN 0 4096 0.0.0.0:${port} 0.0.0.0:* users:(("systemd",pid=1,fd=77))\n`;
            listeners6 = `LISTEN 0 4096 [::]:${port} [::]:* users:(("systemd",pid=1,fd=79))\n`;
            socketUnits = `0.0.0.0:${port} remote-login.socket remote-login.service\n[::]:${port} remote-login.socket remote-login.service\n`;
        },
        /** `Accept=yes`: systemd starts one sshd per connection and names no service for the socket. */
        async listenPerConnectionSsh(port = 2205) {
            await this.listenSocketSsh('/usr/sbin/sshd', true, port);
            perConnection = true; listeners4 = '';
            listeners6 = `LISTEN 0 4096 *:${port} *:* users:(("systemd",pid=1,fd=79))\n`;
            socketUnits = `[::]:${port} remote-login.socket -\n`;
        },
        connectSsh(port: number) {
            connected = `0 0 10.10.0.4:${port} 203.0.113.4:50000 users:(("sshd-session",pid=414,fd=4))\n0 0 10.10.0.4:41000 203.0.113.4:443 users:(("curl",pid=415,fd=4))\n`;
        },
        setUdp(ipv4: string, ipv6 = '') { udp4 = ipv4; udp6 = ipv6; },
        setNativePolicy(value: unknown) { nativePolicy = value; },
        unreadableNetwork() { networkReadable = false; },
        missingNft() { nftAvailable = false; }, rejectValidation() { validate = false; },
        rejectBootVerification() { bootVerification = false; } };
}

type NativeStage = Readonly<{ verify(): Promise<boolean>; commit(): Promise<void>; undo(): Promise<void> }>;
async function stage(f: Awaited<ReturnType<typeof fixture>>, step = f.step): Promise<NativeStage> {
    // The real backend is exercised; this runtime lookup keeps the intended
    // RED compilable before its typed stage port has co-landed.
    const start: unknown = Reflect.get(f.backend, 'stage');
    if (typeof start !== 'function') throw new Error('Native firewall stage port is missing');
    return await Reflect.apply(start, f.backend, [step]) as NativeStage;
}

describe('native owned firewall', () => {
    it('refuses to turn on where every connection arrives over the provider\'s own link', async () => {
        // A hosted sandbox, recorded 2026-12-24: one link-local address, the provider's program on 49983.
        const f = await fixture();
        const link = { address: '169.254.0.21', family: 'IPv4', cidr: '169.254.0.21/30', internal: false, netmask: '255.255.255.252', mac: '02:fc:00:00:00:05' } as const;
        f.setNetwork({ routes4: [{ dst: 'default', dev: 'eth0', gateway: '169.254.0.22' }], interfaces: { eth0: [link] } });
        await f.listenNonSsh('LISTEN 0 4096 0.0.0.0:49983 0.0.0.0:* users:(("service-proxy",pid=413,fd=11))\n');
        const observe = () => f.backend.observe(createMachineFirewallTransitionObservationStepV1(boundedTransitionIntent({ kind: 'closed' })));
        expect(readMachineFirewallTransitionFactsV1(await observe())).toMatchObject({ status: 'unavailable', requiredFact: 'providerConnection',
            remedy: expect.stringContaining('provider') });
        // A private link beside an address of its own is an ordinary server.
        f.setNetwork({ interfaces: { eth0: [link, { ...link, address: '203.0.113.7', cidr: '203.0.113.7/24' }],
            tun42: [{ ...link, address: '100.96.0.4', cidr: '100.96.0.4/16' }] } });
        expect(readMachineFirewallTransitionFactsV1(await observe())).toMatchObject({ status: 'available' });
    });
    it.each([undefined, { status: 'ready' as const, bindings: { publicBindings: [] } }])(
        'names a fact of the computer that could not be read instead of asking to repair firewall rules (Caddy: %j)', caddy => {
            const firewallTransition: MachineSetupStepObservationV1['facts'] = {
                status: 'unavailable', requiredFact: 'kernelRoutes',
            };
            if (caddy) firewallTransition.caddy = caddy;
            const observed = readMachineFirewallTransitionFactsV1({ stepId: 'reachability-native-facts',
                status: 'unavailable', reason: 'required_fact_unavailable', facts: { firewallTransition } });
            expect(observed).toMatchObject({ status: 'unavailable', requiredFact: 'kernelRoutes',
                remedy: expect.stringMatching(/couldn't read.*kernelRoutes/), ...(caddy ? { caddy } : {}) });
        });
    it('closes wildcard SSH after nft elides address-family selectors implied by source addresses', async () => {
        // Captured from QA-DOMAIN-1104, nft -s, 2026-11-04: nft omits the
        // redundant meta nfproto before an ip/ip6 source-address expression.
        const f = await fixture(undefined, table => table.replace(/meta nfproto ipv4 ip saddr/g, 'ip saddr')
            .replace(/meta nfproto ipv6 ip6 saddr/g, 'ip6 saddr'));
        await f.listenSsh('LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n',
            'LISTEN 0 128 [::]:22 [::]:* users:(("sshd",pid=412,fd=4))\n');
        const intent = boundedTransitionIntent({ kind: 'closed' });
        const facts = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
        const transition = materializeMachineFirewallTransitionV1(intent, facts);
        if (transition.status !== 'ready') throw new Error(`Unexpected transition ${transition.reason}`);
        const plans = await Promise.all(transition.steps.map(async step => ({
            plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }),
        })));
        const verifiedStages: number[] = [];
        const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
            expect(await staged.verifyNative()).toBe(true);
            verifiedStages.push(staged.planIndex);
            const table = f.readEffectiveTable()!;
            if (staged.planIndex === 0) expect(table).toContain('tcp dport 22 accept');
            else expect(table).not.toContain('tcp dport 22 accept');
            return staged.planIndex === 0 ? 'continue' : 'commit';
        } });
        expect(result).toMatchObject({ status: 'applied' });
        expect(verifiedStages).toEqual([0, 1]);
        expect(f.readEffectiveTable()).not.toContain('tcp dport 22 accept');
    });

    it('requires reconciliation of an inconsistent partial table before a newly reviewed closure can converge', async () => {
        let elideFamily = false;
        const canonicalize = (value: string) => value.replace(/meta nfproto ipv4 ip saddr/g, 'ip saddr');
        const f = await fixture(undefined, table => elideFamily ? canonicalize(table) : table);
        await f.listenSsh('LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
        const partialRules = rules.replace('    ct state new drop',
            '    iifname "ens18" meta nfproto ipv4 ip saddr 0.0.0.0/0 tcp dport 22 accept\n    ct state new drop');
        await f.backend.apply(MachineRecipeStepV1Schema.parse({ ...f.step, rules: partialRules }));
        elideFamily = true;
        const intent = boundedTransitionIntent({ kind: 'closed' });
        const before = f.calls.length;
        const refused = await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent));
        expect(refused).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
        const inspected = MachineReachabilityInspectResultV1Schema.parse({ machineId: 'machine', metadataVersion: 0,
            posture: null, selections: [], observation: { revision: 0,
                management: { daemon: 'ready', providers: [], publicSsh: 'unknown' }, privateNetworks: [], ingress: [],
                nativeFirewall: readMachineFirewallTransitionFactsV1(refused) } });
        expect(inspected).not.toHaveProperty('plan');
        expect(inspected.observation.nativeFirewall).toMatchObject({ status: 'unavailable',
            requiredFact: 'firewallTransition', remedy: expect.stringContaining('/etc/happier/firewall/rules.nft') });
        const native = inspected.observation.nativeFirewall;
        if (native?.status !== 'unavailable') throw new Error('Missing native refusal');
        for (const nextStep of ['inet happier', 'happier-firewall.service', 'administrator', 'machines.reachability.inspect'])
            expect(native).toHaveProperty('remedy', expect.stringContaining(nextStep));
        expect(materializeMachineFirewallTransitionV1(intent, readMachineFirewallTransitionFactsV1(refused)))
            .toMatchObject({ status: 'review_required', reason: 'required_fact_unavailable' });
        expect(f.calls.slice(before).some(call => call.args.includes('-f')
            || call.executable === 'systemctl' && call.args[0] !== 'show')).toBe(false);
        // Administrator reconciliation is external to the reviewed Action. In
        // this OS fixture it aligns the saved file with the inspected table.
        await f.rootFile(rulesPath, canonicalize(partialRules), 0o644);
        const match = (left: unknown, right: unknown) => ({ match: { op: '==', left, right } });
        f.setNativePolicy({ nftables: [
            { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'drop' } },
            { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
                match({ meta: { key: 'iifname' } }, 'ens18'),
                match({ payload: { protocol: 'ip', field: 'saddr' } }, { prefix: { addr: '0.0.0.0', len: 0 } }),
                match({ payload: { protocol: 'tcp', field: 'dport' } }, 22), { accept: null },
            ] } },
        ] });
        const facts = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
        const transition = materializeMachineFirewallTransitionV1(intent, facts);
        if (transition.status !== 'ready') throw new Error(`Reconciled review refused: ${transition.reason}`);
        const plans = await Promise.all(transition.steps.map(async step => ({
            plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }),
        })));
        const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend,
            onStaged: async staged => staged.planIndex === 0 ? 'continue' : 'commit' });
        expect(result.status).toBe('applied');
        expect(f.readEffectiveTable()).not.toContain('tcp dport 22 accept');
    });

    it('reconciles retained nft 1.1.6 rules using the same symbolic vocabulary as the owned file', async () => {
        // Captured read-only from Lima #43, 2026-11-03: -nn converts ct,
        // nfproto and l4proto values; -s preserves the saved rules' symbols.
        const symbolic = 'table inet happier {\n chain input {\n type filter hook input priority filter - 10; policy accept;\n ct state established,related accept\n iifname "lo" accept\n meta nfproto ipv4 tcp dport 80 accept\n meta nfproto ipv4 tcp dport 443 accept\n ct state new drop\n }\n chain forward {\n type filter hook forward priority filter - 10; policy accept;\n ct state established,related accept\n meta l4proto tcp meta nfproto ipv4 ct original proto-dst 80 accept\n meta l4proto tcp meta nfproto ipv4 ct original proto-dst 443 accept\n ct state new ct direction original ct status dnat drop\n }\n}\n';
        const numeric = symbolic.replaceAll('filter - 10', '-10').replaceAll('established,related', '0x2,0x4')
            .replaceAll('nfproto ipv4', 'nfproto 2').replaceAll('l4proto tcp', 'l4proto 6')
            .replaceAll('state new', 'state 0x8').replaceAll('direction original', 'direction 0').replaceAll('status dnat', 'status 0x20');
        const f = await fixture({ symbolic, numeric });
        const step = MachineRecipeStepV1Schema.parse({ ...f.step,
            rules: 'table inet happier\ndelete table inet happier\n' + symbolic });
        const plan = await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend });
        expect(await applyMachineSetupEffectPlan({ plan, backend: f.backend })).toMatchObject({ status: 'applied' });
        expect(await f.backend.observe(step)).toMatchObject({ status: 'satisfied' });
        const repeated = await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend });
        expect(await applyMachineSetupEffectPlan({ plan: repeated, backend: f.backend })).toMatchObject({ status: 'applied' });
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(step.kind === 'firewall' ? step.rules : '');
    });

    it('derives retained SSH policy before Ubuntu 26.04 socket activation with nft 1.1.6 list expressions', async () => {
        const f = await fixture();
        await f.backend.apply(f.step);
        await f.listenSocketSsh(undefined, true, 22);
        f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('2001:db8::4')] } });
        // Read-only capture from guest c7911a7d, payload v3, 2026-11-03.
        // This partial Domain policy permits HTTP(S), but no new SSH traffic.
        f.setNativePolicy({ nftables: [
            {"metainfo": {"version": "1.1.6", "release_name": "Commodore Bullmoose #7", "json_schema_version": 1}},
            {"table": {"family": "inet", "name": "happier", "handle": 14}},
            {"chain": {"family": "inet", "table": "happier", "name": "input", "handle": 1, "type": "filter", "hook": "input", "prio": -10, "policy": "accept"}},
            {"chain": {"family": "inet", "table": "happier", "name": "forward", "handle": 2, "type": "filter", "hook": "forward", "prio": -10, "policy": "accept"}},
            {"rule": {"family": "inet", "table": "happier", "chain": "input", "handle": 3, "expr": [{"match": {"op": "in", "left": {"ct": {"key": "state"}}, "right": ["established", "related"]}}, {"accept": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "input", "handle": 4, "expr": [{"match": {"op": "==", "left": {"meta": {"key": "iifname"}}, "right": "lo"}}, {"accept": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "input", "handle": 5, "expr": [{"match": {"op": "==", "left": {"meta": {"key": "nfproto"}}, "right": "ipv4"}}, {"match": {"op": "==", "left": {"payload": {"protocol": "tcp", "field": "dport"}}, "right": 80}}, {"accept": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "input", "handle": 6, "expr": [{"match": {"op": "==", "left": {"meta": {"key": "nfproto"}}, "right": "ipv4"}}, {"match": {"op": "==", "left": {"payload": {"protocol": "tcp", "field": "dport"}}, "right": 443}}, {"accept": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "input", "handle": 7, "expr": [{"match": {"op": "in", "left": {"ct": {"key": "state"}}, "right": "new"}}, {"drop": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "forward", "handle": 8, "expr": [{"match": {"op": "in", "left": {"ct": {"key": "state"}}, "right": ["established", "related"]}}, {"accept": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "forward", "handle": 9, "expr": [{"match": {"op": "==", "left": {"meta": {"key": "l4proto"}}, "right": "tcp"}}, {"match": {"op": "==", "left": {"meta": {"key": "nfproto"}}, "right": "ipv4"}}, {"match": {"op": "==", "left": {"ct": {"key": "proto-dst", "dir": "original"}}, "right": 80}}, {"accept": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "forward", "handle": 10, "expr": [{"match": {"op": "==", "left": {"meta": {"key": "l4proto"}}, "right": "tcp"}}, {"match": {"op": "==", "left": {"meta": {"key": "nfproto"}}, "right": "ipv4"}}, {"match": {"op": "==", "left": {"ct": {"key": "proto-dst", "dir": "original"}}, "right": 443}}, {"accept": null}]}},
            {"rule": {"family": "inet", "table": "happier", "chain": "forward", "handle": 11, "expr": [{"match": {"op": "in", "left": {"ct": {"key": "state"}}, "right": "new"}}, {"match": {"op": "==", "left": {"ct": {"key": "direction"}}, "right": "original"}}, {"match": {"op": "in", "left": {"ct": {"key": "status"}}, "right": "dnat"}}, {"drop": null}]}},
        ] });
        expect(readMachineFirewallTransitionFactsV1(await f.backend.observe(f.step))).toMatchObject({
            status: 'available', ownedTable: 'present', retainedSshEndpoints: [
                { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 22, sourceCidrs: [] },
                { interfaceName: 'ens18', hostAddress: '::', port: 22, sourceCidrs: [] },
            ],
        });
        await expect(f.fs.lstat(f.disk('/run/sshd'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(f.calls.some(call => call.executable === '/usr/sbin/sshd')).toBe(false);
    });

    it('observes route-selected external and exposure-selected private interfaces and every live SSH endpoint without guessing from private addresses', async () => {
        const f = await fixture();
        await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\nLISTEN 0 128 0.0.0.0:2206 0.0.0.0:* users:(("sshd",pid=412,fd=4))\n');
        const step = MachineRecipeStepV1Schema.parse({ ...f.step, exposures: [{ requirementId: 'caddy-origin',
            hostAddress: '100.96.0.4', hostPort: 18080, containerPort: 8080, protocol: 'tcp', exposure: 'privateNetwork',
            providerId: 'selected-provider', networkIdentity: 'selected-network' }] });
        const observation = await f.backend.observe(step);
        expect(observation.status).toBe('drifted');
        expect(observation.facts).toMatchObject({
            firewallTransition: { status: 'available', externalInterfaces: ['ens18'],
                privateInterfaces: [{ providerId: 'selected-provider', networkIdentity: 'selected-network', hostAddress: '100.96.0.4', interfaceName: 'tun42' }] },
        });
        const transition = observation.facts.firewallTransition;
        const endpoints: unknown = transition !== null && typeof transition === 'object' ? Reflect.get(transition, 'retainedSshEndpoints') : undefined;
        expect(endpoints).toEqual(expect.arrayContaining([
                { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
                { interfaceName: 'tun42', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
                { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2206, sourceCidrs: ['0.0.0.0/0'] },
                { interfaceName: 'tun42', hostAddress: '0.0.0.0', port: 2206, sourceCidrs: ['0.0.0.0/0'] },
            ]));
        expect(endpoints).toHaveLength(4);
        // No owned chain existed: neutral permits cannot weaken foreign chains.
        await expect(f.fs.lstat(f.disk(rulesPath))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(f.calls.some(call => call.args.includes('-f') || call.executable === 'systemctl' && call.args[0] !== 'show')).toBe(false);
    });

    it('retains systemd-activated SSH sockets in both families before sshd starts, without assuming a port or unit name', async () => {
        const f = await fixture();
        await f.listenSocketSsh();
        const facts = readMachineFirewallTransitionFactsV1(await f.backend.observe(f.step));
        expect(facts).toMatchObject({ status: 'available', retainedSshEndpoints: [
            { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
            { interfaceName: 'tun42', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
        ] });
        // The actual kernel family/address inventory decides endpoint presence.
        // Add IPv6 to the OS boundary so the v6 listener is observable here too.
        f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('2001:db8::4')] } });
        const dual = readMachineFirewallTransitionFactsV1(await f.backend.observe(f.step));
        expect(dual).toMatchObject({ status: 'available', retainedSshEndpoints: [
            { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
            { interfaceName: 'ens18', hostAddress: '::', port: 2205, sourceCidrs: ['::/0'] },
        ] });
        expect(f.calls.filter(call => call.executable === 'systemctl' && call.args[0] === 'list-sockets')).toHaveLength(2);
        expect(f.calls.filter(call => call.executable === 'systemctl' && call.args.includes('--property=ExecStart'))).toHaveLength(2);
    });

    it('keeps SSH that systemd starts for each connection, for IPv4 too when one socket serves both families', async () => {
        const f = await fixture();
        await f.listenPerConnectionSsh();
        f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('2001:db8::4')] } });
        expect(readMachineFirewallTransitionFactsV1(await f.backend.observe(f.step))).toMatchObject({ status: 'available', retainedSshEndpoints: [
            { interfaceName: 'ens18', hostAddress: '::', port: 2205 }, { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205 },
        ] });
    });

    it('keeps the port people are connected to over SSH when its listener is another program', async () => {
        const f = await fixture();
        await f.listenNonSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("service-proxy",pid=413,fd=3))\nLISTEN 0 128 0.0.0.0:8080 0.0.0.0:* users:(("service-proxy",pid=413,fd=4))\n');
        await f.fs.mkdir(f.disk('/proc/414'), { recursive: true, mode: 0o755 });
        await f.rootFile('/usr/sbin/sshd-session', 'system sshd executable fixture', 0o755);
        await f.fs.symlink('/usr/sbin/sshd-session', f.disk('/proc/414/exe'));
        f.connectSsh(2205);
        expect(readMachineFirewallTransitionFactsV1(await f.backend.observe(f.step))).toMatchObject({ status: 'available', retainedSshEndpoints: [
            { interfaceName: 'ens18', port: 2205 }, { interfaceName: 'tun42', port: 2205 },
        ] });
    });

    it('does not label another socket-activated service SSH and leaves unreadable activation facts unanswered', async () => {
        const other = await fixture();
        await other.listenSocketSsh('/usr/sbin/another-service');
        expect(readMachineFirewallTransitionFactsV1(await other.backend.observe(other.step)))
            .toMatchObject({ status: 'available', retainedSshEndpoints: [] });
        const unavailable = await fixture();
        await unavailable.listenSocketSsh('/usr/sbin/sshd', false);
        expect(readMachineFirewallTransitionFactsV1(await unavailable.backend.observe(unavailable.step)))
            .toMatchObject({ status: 'unavailable', requiredFact: 'sshListeners' });
    });

    it('reports a positively empty live SSH listener set rather than inventing port 22', async () => {
        const f = await fixture();
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'drifted', facts: {
            firewallTransition: { status: 'available', externalInterfaces: ['ens18'], privateInterfaces: [], retainedSshEndpoints: [] },
        } });
    });

    it('retains a non-root sshd listener through the protected system executable identity, not the process uid', async () => {
        const f = await fixture();
        await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n', '', 1001);
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'drifted', facts: {
            firewallTransition: { status: 'available', retainedSshEndpoints: [
                { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
                { interfaceName: 'tun42', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
            ] },
        } });
    });

    it('does not need the owner of a listener that only this computer can reach', async () => {
        const f = await fixture();
        await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\nLISTEN 0 4096 127.0.0.1:40403 0.0.0.0:*\n',
            'LISTEN 0 4096 [::1]:40404 [::]:*\n');
        expect(readMachineFirewallTransitionFactsV1(await f.backend.observe(f.step))).toMatchObject({ status: 'available', retainedSshEndpoints: [
            { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205 },
            { interfaceName: 'tun42', hostAddress: '0.0.0.0', port: 2205 },
        ] });
    });

    it('does not stop for a listener without a program, such as a file share the kernel serves itself', async () => {
        const f = await fixture();
        await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\nLISTEN 0 64 0.0.0.0:2049 0.0.0.0:*\n');
        const facts = readMachineFirewallTransitionFactsV1(await f.backend.observe(f.step));
        expect(facts).toMatchObject({ status: 'available', retainedSshEndpoints: [
            { interfaceName: 'ens18', port: 2205 }, { interfaceName: 'tun42', port: 2205 }] });
    });

    it('does not turn a user-writable executable merely named sshd into a retained SSH allow', async () => {
        const f = await fixture();
        await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
        await f.fs.mkdir(f.disk('/home/daemon'), { recursive: true, mode: 0o755 });
        await f.fs.writeFile(f.disk('/home/daemon/sshd'), 'not a system SSH executable', { mode: 0o755 });
        os.owners.set((await f.fs.lstat(f.disk('/home/daemon/sshd'))).ino, { uid: 1001, gid: 1001 });
        await f.fs.unlink(f.disk('/proc/412/exe'));
        await f.fs.symlink('/home/daemon/sshd', f.disk('/proc/412/exe'));
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'drifted', facts: {
            firewallTransition: { status: 'unavailable', requiredFact: 'sshExecutableIdentity' },
        } });
    });

    it.each(['unreadable kernel facts', 'unmapped selected private address', 'ambiguous selected private address', 'external interface selected as private'] as const)(
        'does not fabricate native transition facts for %s', async failure => {
            const f = await fixture();
            if (failure === 'unreadable kernel facts') f.unreadableNetwork();
            if (failure === 'unmapped selected private address') f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')] } });
            if (failure === 'ambiguous selected private address') f.setNetwork({ interfaces: {
                ens18: [nativeInterface('10.10.0.4')], tun42: [nativeInterface('100.96.0.4')], tun43: [nativeInterface('100.96.0.4')],
            } });
            const step = MachineRecipeStepV1Schema.parse({ ...f.step, exposures: [{ requirementId: 'private-origin',
                hostAddress: failure === 'external interface selected as private' ? '10.10.0.4' : '100.96.0.4',
                hostPort: 18080, protocol: 'tcp', exposure: 'privateNetwork', providerId: 'selected-provider', networkIdentity: 'selected-network' }] });
            expect(await f.backend.observe(step)).toMatchObject({ status: 'unavailable', reason: 'required_fact_unavailable' });
            await expect(f.fs.lstat(f.disk(rulesPath))).rejects.toMatchObject({ code: 'ENOENT' });
        });

    it.each([
        { label: 'set expression', states: { set: ['established', 'related'] } },
        { label: 'nft 1.1.6 list expression', states: ['established', 'related'] },
    ])('retains the source restriction proved by the existing owned native policy with $label, not a listener-derived global allow', async ({ states }) => {
        const f = await fixture();
        const original = MachineRecipeStepV1Schema.parse({ ...f.step,
            rules: rules.replace('ct state new drop', 'iifname "ens18" ip saddr 198.51.100.0/24 tcp dport 2205 accept\n    ct state new drop') });
        await f.backend.apply(original);
        await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
        f.setNativePolicy({ nftables: [
            { table: { family: 'inet', name: 'happier' } },
            { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', prio: -10, policy: 'accept' } },
            { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
                { match: { op: 'in', left: { ct: { key: 'state' } }, right: states } }, { accept: null },
            ] } },
            { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [{ match: { op: '==', left: { meta: { key: 'iifname' } }, right: 'lo' } }, { accept: null }] } },
            // A real published database INPUT permit precedes SSH. Its concrete
            // destination must not make a different-port wildcard SSH policy unknowable.
            { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
                { match: { op: '==', left: { meta: { key: 'iifname' } }, right: 'tun42' } },
                { match: { op: '==', left: { payload: { protocol: 'ip', field: 'saddr' } }, right: { prefix: { addr: '100.96.0.0', len: 16 } } } },
                { match: { op: '==', left: { payload: { protocol: 'ip', field: 'daddr' } }, right: '100.96.0.4' } },
                { match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: 25432 } }, { accept: null },
            ] } },
            { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
                { match: { op: '==', left: { meta: { key: 'iifname' } }, right: 'ens18' } },
                { match: { op: '==', left: { payload: { protocol: 'ip', field: 'saddr' } }, right: { prefix: { addr: '198.51.100.0', len: 24 } } } },
                { match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: 2205 } }, { accept: null },
            ] } },
            { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [{ match: { op: '==', left: { ct: { key: 'state' } }, right: 'new' } }, { drop: null }] } },
        ] });
        expect(await f.backend.observe(original)).toMatchObject({ status: 'satisfied', facts: {
            firewallTransition: { status: 'available', retainedSshEndpoints: [
                { interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['198.51.100.0/24'] },
                { interfaceName: 'tun42', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: [] },
            ] },
        } });
    });

    it('keeps ordinary firewall readiness while refusing transition facts for an unsupported existing owned policy', async () => {
        const f = await fixture();
        const originalRules = rules.replace('ct state new drop', 'jump custom\n    ct state new drop').replace('  chain forward', '  chain custom {\n    tcp dport 2205 accept\n  }\n  chain forward');
        const original = MachineRecipeStepV1Schema.parse({ ...f.step,
            rules: originalRules });
        await f.backend.apply(original);
        await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
        f.setNativePolicy({ nftables: [
            { table: { family: 'inet', name: 'happier' } },
            { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', prio: -10, policy: 'accept' } },
            { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [{ jump: { target: 'custom' } }] } },
        ] });
        expect(await f.backend.observe(original)).toMatchObject({ status: 'satisfied', facts: {
            firewallTransition: { status: 'unavailable', requiredFact: 'retainedSshPolicy' },
        } });
        expect(f.readEffectiveTable()).toBe(originalRules);
    });

    it('does not mutate native firewall or boot state for an already satisfied staged plan', async () => {
        const f = await fixture();
        await f.backend.apply(f.step);
        const before = f.calls.length;
        const staged = await stage(f);
        expect(await staged.verify()).toBe(true);
        await staged.commit();
        expect(f.calls.slice(before).filter(call => call.executable === '/usr/sbin/nft' && call.args.includes('-f') && !call.args.includes('-c')
            || call.executable === 'systemctl' && call.args[0] !== 'show')).toEqual([]);
    });

    it('does not certify original restoration when an already satisfied stage loses native boot proof before undo', async () => {
        const f = await fixture();
        await f.backend.apply(f.step);
        const plan = await checkMachineSetupEffectPlan({ basis, steps: [f.step], backend: f.backend });
        const before = f.calls.length;
        const result = await applyMachineSetupEffectPlans({ plans: [{ plan }], backend: f.backend,
            onStaged: async () => { f.rejectBootVerification(); return 'undo'; } });
        expect(result.status).toBe('outcome_unknown');
        expect(Reflect.get(result, 'restoration')).toBeUndefined();
        expect(f.calls.slice(before).filter(call => call.executable === '/usr/sbin/nft' && call.args.includes('-f') && !call.args.includes('-c')
            || call.executable === 'systemctl' && call.args[0] !== 'show')).toEqual([]);
    });

    it('reports a positively empty default-route set without inventing an external-interface requirement', async () => {
        const f = await fixture();
        f.setNetwork({ routes4: [], routes6: [] });
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'drifted', facts: {
            firewallTransition: { status: 'available', externalInterfaces: [], privateInterfaces: [], retainedSshEndpoints: [] },
        } });
    });

    it.each(['scoped IPv6', 'unmapped concrete'] as const)('does not silently report an empty available SSH set for a %s listener', async bind => {
        const f = await fixture();
        f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('fe80::4')] } });
        await f.listenSsh(bind === 'unmapped concrete' ? 'LISTEN 0 128 203.0.113.4:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n' : '',
            bind === 'scoped IPv6' ? 'LISTEN 0 128 [fe80::4%ens18]:2205 [::]:* users:(("sshd",pid=412,fd=3))\n' : '');
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'drifted', facts: {
            firewallTransition: { status: 'unavailable', requiredFact: 'sshListeners' },
        } });
    });

    it.each(['absent', 'present', 'unitAbsent', 'drifted'] as const)('exposes serializable recovery from the same captured %s snapshot used by native undo', async initial => {
        const f = await fixture();
        if (initial !== 'absent') await f.backend.apply(f.step);
        if (initial === 'unitAbsent') await f.fs.unlink(f.disk(unitPath));
        if (initial === 'drifted') f.setEffectiveTable(driftedRules);
        const unitPresent = initial === 'present' || initial === 'drifted';
        const previousRules = initial !== 'absent' ? await f.fs.readFile(f.disk(rulesPath), 'utf8') : null;
        const previousUnit = unitPresent ? await f.fs.readFile(f.disk(unitPath), 'utf8') : null;
        const previousTable = f.readEffectiveTable() ?? null;
        const changed = MachineRecipeFirewallStepV1Schema.parse({ ...f.step, rules: rules.replace('ct state new drop', 'tcp dport 443 accept\n    ct state new drop') });
        const staged = await stage(f, changed);
        const recovery: unknown = Reflect.get(staged, 'recovery');
        const expected = {
            rules: previousRules === null ? { kind: 'absent' } : { kind: 'file', content: previousRules },
            unit: previousUnit === null ? { kind: 'absent' } : { kind: 'file', content: previousUnit },
            table: previousTable, boot: { present: unitPresent, enabled: unitPresent, running: unitPresent },
        };
        const undoStart = f.calls.length;
        try {
            expect(recovery).toMatchObject({ ...expected, restore: { capturedAt: expect.any(String), commands: expect.any(Array) } });
            const saved = recovery as typeof expected & { restore: { commands: string[] } };
            expect(saved.restore.commands.join('\n')).toContain(initial === 'absent' ? "'delete' 'table' 'inet' 'happier'" : '-f');
            expect(saved.restore.commands.join('\n')).toContain(unitPresent ? 'enable' : 'disable');
            expect(MachineFirewallRecoveryV1Schema.parse(expected)).toEqual(expected);
            expect(MachineFirewallRecoveryV1Schema.parse(JSON.parse(JSON.stringify(recovery)))).toEqual(recovery);
            expect(MachineEffectInternalRecordSchema.parse({ type: 'firewall.staged', planIndex: 0, planDigest: 'a'.repeat(64), recovery })).toHaveProperty('recovery', recovery);
        } finally { await staged.undo(); }
        expect(f.readEffectiveTable() ?? null).toBe(previousTable);
        const saved = MachineFirewallRecoveryV1Schema.parse(recovery);
        const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
        const executed = f.calls.slice(undoStart).filter(call =>
            call.executable === 'systemctl' && ['stop', 'disable', 'enable', 'start', 'daemon-reload'].includes(call.args[0]!)
            || call.executable === '/usr/sbin/nft' && ['-f', 'delete'].includes(call.args[0]!));
        expect(saved.restore!.commands.filter(command => command !== 'set -e' && (!/^(?:printf|rm) /.test(command) || command.includes('|')))).toEqual(
            executed.map(call => {
                const command = [call.executable, ...call.args].map(quote).join(' ');
                return expect.stringContaining(call.inputBytes
                    ? `printf '%s' ${quote(Buffer.from(call.inputBytes).toString('utf8'))} | ${command}` : command);
            }));
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8').catch(() => null)).toBe(previousRules);
        expect(await f.fs.readFile(f.disk(unitPath), 'utf8').catch(() => null)).toBe(previousUnit);
    });

    it('persists only root-owned exact rules and the independent native boot unit through the typed interpreter', async () => {
        const f = await fixture();
        const plan = await checkMachineSetupEffectPlan({ basis, steps: [f.step], backend: f.backend });
        expect(plan.nativeFacts[0]?.status).toBe('drifted');
        expect((await applyMachineSetupEffectPlan({ plan, backend: f.backend })).status).toBe('applied');
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(rules);
        expect((await f.fs.lstat(f.disk(rulesPath))).mode & 0o777).toBe(0o600);
        expect(os.owners.get((await f.fs.lstat(f.disk(rulesPath))).ino)).toEqual({ uid: 0, gid: 0 });
        expect(await f.fs.readFile(f.disk(unitPath), 'utf8')).toBe('[Unit]\nDescription=Happier owned firewall\nAfter=network-pre.target docker.service\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/sbin/nft -f /etc/happier/firewall/rules.nft\n\n[Install]\nWantedBy=multi-user.target\n');
        expect(os.owners.get((await f.fs.lstat(f.disk(unitPath))).ino)).toEqual({ uid: 0, gid: 0 });
        expect((await f.fs.lstat(f.disk(unitPath))).mode & 0o022).toBe(0);
        expect(f.calls.some(call => call.executable === '/usr/sbin/nft' && call.args.includes('-c'))).toBe(true);
        expect((await f.backend.observe(f.step)).status).toBe('satisfied');
    });

    it('reports system nft absence as unsupported, with no persistence or native mutation', async () => {
        const f = await fixture(); f.missingNft();
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'unsupported', reason: 'required_fact_unavailable' });
        await expect(f.fs.lstat(f.disk(rulesPath))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(f.calls.some(call => call.executable === 'systemctl' && call.args[0] !== 'show')).toBe(false);
    });

    it('does not replace prior rules or boot state when native candidate validation fails', async () => {
        const f = await fixture(); f.rejectValidation();
        const plan = await checkMachineSetupEffectPlan({ basis, steps: [f.step], backend: f.backend });
        expect((await applyMachineSetupEffectPlan({ plan, backend: f.backend })).status).toBe('failed');
        await expect(f.fs.lstat(f.disk(rulesPath))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(f.fs.lstat(f.disk(unitPath))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('rejects includes and foreign-table commands before persistence or native activation', async () => {
        const f = await fixture();
        for (const value of [rules + 'include "/tmp/daemon-owned.nft"\n', rules.replace('chain input', 'include "/tmp/owned.nft"\n  chain input'),
            rules.replace('table inet happier {', 'table inet foreign {'), rules + 'flush ruleset\n', rules + 'delete table inet foreign\n',
            rules.replace('ct state new drop', '}\n}\nflush ruleset\n#'), rules.replace('chain input', 'in\\\nclude "/tmp/wrapper.nft"\n chain input')]) {
            expect(await f.backend.observe(MachineRecipeStepV1Schema.parse({ ...f.step, rules: value }))).toMatchObject({ status: 'unavailable', reason: 'validation_failed' });
        }
        await expect(f.fs.lstat(f.disk(rulesPath))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(f.calls.filter(call => call.executable === '/usr/sbin/nft' && call.args.includes('-f'))).toHaveLength(0);
    });

    it('keeps braces and reserved words in strings/comments inert while validating the exact candidate', async () => {
        const f = await fixture();
        const value = rules.replace('ct state new drop', `ct state new drop comment ${JSON.stringify('quoted } include flush " end')} # } include "/tmp/no"\n`);
        const step = MachineRecipeStepV1Schema.parse({ ...f.step, rules: value });
        await f.backend.apply(step);
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(value);
    });

    it('undo restores the exact prior rules, unit and effective owned table after a staged replacement', async () => {
        const f = await fixture();
        await f.backend.apply(f.step);
        const beforeRules = await f.fs.readFile(f.disk(rulesPath), 'utf8');
        const beforeUnit = await f.fs.readFile(f.disk(unitPath), 'utf8');
        const changed = MachineRecipeFirewallStepV1Schema.parse({ ...f.step, rules: rules.replace('ct state new drop', 'meta l4proto tcp tcp dport 443 accept\n    ct state new drop') });
        const staged = await stage(f, changed);
        expect(await staged.verify()).toBe(true);
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).not.toBe(beforeRules);
        await staged.undo();
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(beforeRules);
        expect(await f.fs.readFile(f.disk(unitPath), 'utf8')).toBe(beforeUnit);
        expect((await f.backend.observe(f.step)).status).toBe('satisfied');
    });

    it.each([
        { selector: 'ip', host: '192.168.5.2/32', nativeHost: '192.168.5.2',
            differentHost: '192.168.5.3', subnet: '192.168.5.0/24' },
        { selector: 'ip6', host: '2001:0DB8:0:0:0:0:0:2/128', nativeHost: '2001:db8::2',
            differentHost: '2001:db8::3', subnet: '2001:db8::/64' },
    ])('verifies and rolls back a canonical nftables $selector host rule and rejects real drift', async ({
        selector, host, nativeHost, differentHost, subnet,
    }) => {
        const hostRules = rules.replace('    ct state new drop',
            `    iifname "eth0" ${selector} saddr ${host} tcp dport 22 accept\n    ct state new drop`);
        const f = await fixture(undefined, table => table.replace(host, nativeHost));
        const step = { ...f.step, rules: hostRules };
        const staged = await stage(f, step);
        expect(await staged.verify()).toBe(true);

        for (const drift of [differentHost, subnet]) {
            f.setEffectiveTable(hostRules.replace(host, drift));
            expect(await staged.verify()).toBe(false);
            await expect(staged.undo()).rejects.toMatchObject({ reasonCode: 'foreign_effect_conflict' });
            expect(f.readEffectiveTable()).toContain(drift);
        }

        f.setEffectiveTable(hostRules.replace(host, nativeHost));
        await staged.undo();
        expect(f.readEffectiveTable()).toBeUndefined();
        await expect(f.fs.lstat(f.disk(rulesPath))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('reports boot verification failure and restores the previously absent state', async () => {
        const f = await fixture(); f.rejectBootVerification();
        await expect(stage(f)).rejects.toMatchObject({ reasonCode: 'required_fact_unavailable' });
        await expect(f.fs.lstat(f.disk(rulesPath))).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(f.fs.lstat(f.disk(unitPath))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('refuses a daemon-owned system nft executable and symlinked executable before any native dispatch', async () => {
        const f = await fixture();
        const executable = f.disk('/usr/sbin/nft');
        const inode = (await f.fs.lstat(executable)).ino;
        os.owners.set(inode, { uid: 1001, gid: 1001 });
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
        expect(f.calls).toHaveLength(0);
        await f.fs.unlink(executable);
        await f.fs.symlink('/tmp/daemon-wrapper', executable);
        expect(await f.backend.observe(f.step)).toMatchObject({ status: 'unavailable', reason: 'foreign_effect_conflict' });
        expect(f.calls).toHaveLength(0);
    });

    it.each(['reachability refusal', 'cancellation'] as const)('retains the first undo across two reviewed stages and verifies original SSH restoration after %s', async termination => {
        const f = await fixture();
        const controller = new AbortController();
        const original = MachineRecipeStepV1Schema.parse({ ...f.step,
            rules: rules.replace('ct state new drop', 'meta l4proto tcp tcp dport 22 accept\n    ct state new drop') });
        await f.backend.apply(original);
        const originalBytes = await f.fs.readFile(f.disk(rulesPath), 'utf8');
        const originalUnit = await f.fs.readFile(f.disk(unitPath), 'utf8');
        const originalTable = f.readEffectiveTable();
        const stageARules = rules.replace('ct state new drop', 'meta l4proto tcp tcp dport { 22, 443 } accept\n    ct state new drop');
        const stageA = MachineRecipeStepV1Schema.parse({ ...f.step,
            rules: stageARules });
        const plans = await Promise.all([stageA, f.step].map(async step => {
            const plan = await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend });
            return { plan };
        }));
        const observedStages: number[] = [];
        const recovery: unknown[] = [];
        let closedPostureWritten = false;
        // Reachability transport and persistence are the future P21 consumer's
        // system boundaries; this test does not implement its posture transition.
        const finalReachabilityProbe = async () => false;
        const postureCas = async () => { closedPostureWritten = true; };
        const input = { plans, backend: f.backend, signal: controller.signal,
            onStaged: async (stage: Readonly<{ planIndex: number }>) => {
                const { planIndex } = stage;
                observedStages.push(planIndex);
                recovery.push(Reflect.get(stage, 'recovery'));
                if (planIndex === 0) {
                    // Genuine native-effect boundary state: the intermediate
                    // policy retains the existing SSH permit.
                    expect(f.readEffectiveTable()).toContain('dport { 22, 443 } accept');
                    return 'continue' as const;
                }
                // The exact external/daemon reachability probe fails before
                // P21 may write closed posture; it requests full invocation undo.
                if (await finalReachabilityProbe()) { await postureCas(); return 'commit' as const; }
                if (termination === 'cancellation') controller.abort();
                return 'undo' as const;
            } };
        const result = await applyMachineSetupEffectPlans(input);
        expect(observedStages).toEqual([0, 1]);
        expect(result.status).toBe('cancelled');
        expect(recovery).toMatchObject([
            { rules: { kind: 'file', content: originalBytes }, unit: { kind: 'file', content: originalUnit },
                table: originalTable, boot: { present: true, enabled: true, running: true } },
            { rules: { kind: 'file', content: stageARules }, unit: { kind: 'file', content: originalUnit },
                table: stageARules, boot: { present: true, enabled: true, running: true } },
        ]);
        const restoration: unknown = Reflect.get(result, 'restoration');
        expect(restoration).toEqual({ status: 'verified', recovery: recovery[0] });
        if (restoration === null || typeof restoration !== 'object') throw new Error('Missing native restoration proof');
        expect(Reflect.get(restoration, 'recovery')).toBe(recovery[0]);
        expect(closedPostureWritten).toBe(false);
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(originalBytes);
        expect(f.readEffectiveTable()).toContain('tcp dport 22 accept');
        expect((await f.backend.observe(original)).status).toBe('satisfied');
    });

    it('keeps staged recovery unknown when the native owner cannot verify restored boot state', async () => {
        const f = await fixture();
        const original = MachineRecipeStepV1Schema.parse({ ...f.step,
            rules: rules.replace('ct state new drop', 'meta l4proto tcp tcp dport 22 accept\n    ct state new drop') });
        await f.backend.apply(original);
        const originalBytes = await f.fs.readFile(f.disk(rulesPath), 'utf8');
        const stageA = MachineRecipeStepV1Schema.parse({ ...f.step,
            rules: rules.replace('ct state new drop', 'meta l4proto tcp tcp dport { 22, 443 } accept\n    ct state new drop') });
        const plans = await Promise.all([stageA, f.step].map(async step => ({
            plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }),
        })));
        const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend,
            onStaged: async ({ planIndex }) => {
                if (planIndex === 0) return 'continue';
                // This is the existing systemctl observation boundary, not a
                // mocked undo result. Native undo must reject its unproven boot.
                f.rejectBootVerification();
                return 'undo';
            } });
        expect(result.status).toBe('outcome_unknown');
        expect(Reflect.get(result, 'restoration')).toBeUndefined();
        expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(originalBytes);
        expect(f.readEffectiveTable()).toContain('tcp dport 22 accept');
        expect((await f.backend.observe(original)).status).toBe('drifted');
    });
});

function boundedTransitionIntent(publicSsh: { kind: 'closed' } | { kind: 'open'; port: number; sourceCidrs: string[] }) {
  return MachineFirewallTransitionIntentV1Schema.parse({ v: 1, kind: 'retainSsh', publicSsh,
    caddy: { publicBindings: [{ requirementId: 'domain-https', hostAddress: '203.0.113.9', hostPort: 443,
      containerPort: 8443, protocol: 'tcp', exposure: 'public' }],
      privateBinding: { exposure: { requirementId: 'private-origin', hostAddress: '100.96.0.4', hostPort: 18080,
        containerPort: 8080, protocol: 'tcp', exposure: 'privateNetwork', providerId: 'selected-provider', networkIdentity: 'selected-network' },
        interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'] } } });
}

describe('native firewall bounded transition owner', () => {
  it('preserves shared database, Domain and SSH permits through recipe → share → Domain → recipe narrowed', async () => {
    const f = await fixture();
    await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    const recipe = (open: Parameters<typeof renderMachineFirewallOpenPortsV1>[0]) => ({
      ...f.step, id: 'owned-firewall', ...renderMachineFirewallOpenPortsV1(open),
    });
    await f.backend.apply(recipe({ tcp: ['2205', '443', '8443', '9443'], udp: ['5353'] }));
    // Native JSON for the recipe's unscoped SSH permit, before the next
    // writer converts it to the retained interface/source form.
    f.setNativePolicy({ nftables: [
      { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'accept' } },
      { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
        { match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: 2205 } }, { accept: null },
      ] } },
      { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
        { match: { op: '==', left: { ct: { key: 'state' } }, right: 'new' } }, { drop: null },
      ] } },
    ] });
    const base = boundedTransitionIntent({ kind: 'closed' });
    const share = MachineFirewallTransitionIntentV1Schema.parse({ ...base, kind: 'preserveSsh', caddy: {},
      privateWorkloadBindings: { environmentId: 'data-environment', bindings: [{ ...base.caddy.privateBinding,
        exposure: { ...base.caddy.privateBinding!.exposure, requirementId: 'database', hostPort: 25432, containerPort: 5432 } }] } });
    const apply = async (intent: typeof base) => {
      const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
      const candidate = materializeMachineFirewallTransitionV1(intent, native);
      if (candidate.status !== 'ready') throw new Error(`Unexpected refusal ${JSON.stringify(candidate)}`);
      await f.backend.apply(candidate.steps[1]);
    };
    await apply(share);
    f.setNativePolicy(undefined);
    await apply(MachineFirewallTransitionIntentV1Schema.parse({ ...base, kind: 'preserveSsh' }));
    expect(f.readEffectiveTable()).toContain('tcp dport 25432 accept');
    expect(f.readEffectiveTable()).toContain('tcp dport 443 accept');
    expect(f.readEffectiveTable()).toContain('tcp dport 2205 accept');
    const narrowed = recipe({ tcp: ['9443'], from: ['198.51.100.0/24'] });
    await f.backend.apply(narrowed);
    const table = f.readEffectiveTable()!;
    expect(table).toContain('tcp dport 25432 accept');
    expect(table).toContain('ct original proto-dst 25432 accept');
    expect(table).toContain('tcp dport 443 accept');
    expect(table).toContain('tcp dport 18080 accept');
    expect(table).toContain('tcp dport 2205 accept');
    expect(table).not.toContain('dport 8443 accept');
    expect(table).not.toContain('proto-dst 8443 accept');
    expect(table).not.toContain('dport 5353 accept');
    expect(table).toContain('ip saddr 198.51.100.0/24 tcp dport 9443 accept');
    expect(table).not.toContain('meta nfproto ipv4 tcp dport 9443 accept');
    expect(table).not.toContain('meta nfproto ipv6 tcp dport 9443 accept');
    expect((await f.backend.observe(narrowed)).status).toBe('satisfied');
    // A later share must consume the narrowed declaration, never resurrect 8443.
    await apply(share);
    expect(f.readEffectiveTable()).not.toContain('dport 8443 accept');
    expect(f.readEffectiveTable()).toContain('tcp dport 25432 accept');
  });
  it.each([
    { title: 'closes a port', before: { tcp: ['22', '443'] }, after: { tcp: ['22'] } },
    { title: 'narrows Allow from', before: { tcp: ['22'] }, after: { tcp: ['22'], from: ['198.51.100.0/24'] } },
    { title: 'repairs live drift', before: { tcp: ['22'] }, after: { tcp: ['22'] } },
  ])('the Firewall recipe $title without transition refusal', async ({ title, before, after }) => {
    const f = await fixture();
    const recipe = { ...f.step, id: 'owned-firewall', ...renderMachineFirewallOpenPortsV1(before) };
    await f.backend.apply(recipe);
    if (title === 'repairs live drift') f.setEffectiveTable(recipe.rules.replace('    iifname "lo" accept',
      '    iifname "lo" accept\n    tcp dport 8081 accept'));
    const replacement = { ...recipe, ...renderMachineFirewallOpenPortsV1(after) };
    const plan = await checkMachineSetupEffectPlan({ basis, steps: [replacement], backend: f.backend });
    expect(await applyMachineSetupEffectPlans({ plans: [{ plan }], backend: f.backend })).toMatchObject({ status: 'applied' });
    expect(f.readEffectiveTable()).toBe(replacement.rules);
  });

  it('replaces its SSH rule for a removed Docker bridge', async () => {
    const f = await fixture();
    await f.listenSsh('LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    f.setNetwork({ interfaces: { ...os.interfaces, 'br-removed': [nativeInterface('172.18.0.1')] } });
    const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...boundedTransitionIntent({ kind: 'closed' }), kind: 'preserveSsh', caddy: {} });
    const initial = materializeMachineFirewallTransitionV1(intent, readMachineFirewallTransitionFactsV1(
      await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent))));
    if (initial.status !== 'ready') throw new Error('Expected initial SSH transition');
    await f.backend.apply(initial.steps[1]);
    expect(f.readEffectiveTable()).toContain('iifname "br-removed"');
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')] } });
    const next = materializeMachineFirewallTransitionV1(intent, readMachineFirewallTransitionFactsV1(
      await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent))));
    expect(next.status).toBe('ready');
    if (next.status !== 'ready') throw new Error('Expected replacement SSH transition');
    await f.backend.apply(next.steps[1]);
    expect(f.readEffectiveTable()).not.toContain('br-removed');
    expect(f.readEffectiveTable()).toContain('tcp dport 22 accept');
  });

  it.each([true, false])('carries the Firewall recipe port 22 through private sharing (declaration: %s)', async declared => {
    const f = await fixture();
    await f.listenSsh('LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    const recipe = { ...f.step, id: 'owned-firewall', ...renderMachineFirewallOpenPortsV1({ tcp: ['22'] }) };
    if (!declared) recipe.rules = recipe.rules.split('\n').filter(line => !line.includes('# happier-opened-ports ')).join('\n');
    await f.backend.apply(recipe);
    // libnftables readback of the recipe's unscoped IPv4 SSH permit.
    f.setNativePolicy({ nftables: [
      { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'accept' } },
      { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
        { match: { op: '==', left: { payload: { protocol: 'tcp', field: 'dport' } }, right: 22 } }, { accept: null },
      ] } },
      { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
        { match: { op: '==', left: { ct: { key: 'state' } }, right: 'new' } }, { drop: null },
      ] } },
    ] });
    const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...boundedTransitionIntent({ kind: 'closed' }), kind: 'preserveSsh', caddy: {} });
    const candidate = materializeMachineFirewallTransitionV1(intent, readMachineFirewallTransitionFactsV1(
      await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent))));
    expect(candidate.status).toBe('ready');
    if (candidate.status !== 'ready') throw new Error('Expected retained recipe permit');
    await f.backend.apply(candidate.steps[1]);
    expect(f.readEffectiveTable()).toContain('tcp dport 22 accept');
  });

  it.each(['Private sharing', 'Domain'])('carries declared opened ports through %s replacement', async surface => {
    const f = await fixture();
    const open = { tcp: ['443'], udp: ['5353'], from: ['198.51.100.0/24', '2001:db8::/64'] };
    await f.backend.apply({ ...f.step, ...renderMachineFirewallOpenPortsV1(open) });
    const base = boundedTransitionIntent({ kind: 'closed' });
    const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...base, kind: 'preserveSsh',
      ...(surface === 'Private sharing' ? { caddy: {}, privateWorkloadBindings: {
        environmentId: 'data-environment', bindings: [base.caddy.privateBinding],
      } } : {}) });
    const facts = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(facts).toMatchObject({ status: 'available', openedPorts: open });
    const candidate = materializeMachineFirewallTransitionV1(intent, facts);
    if (candidate.status !== 'ready') throw new Error('Missing managed write candidate');
    for (const step of candidate.steps) await f.backend.apply(step);
    expect(f.readEffectiveTable()).toContain('ip saddr 198.51.100.0/24 tcp dport 443 accept');
    expect(f.readEffectiveTable()).toContain('ip6 saddr 2001:db8::/64 meta l4proto udp ct original proto-dst 5353 accept');
    const again = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(again).toMatchObject({ status: 'available', openedPorts: open });
  });

  it.each(['Private sharing', 'Domain'])('refuses %s with undeclared 443 permits', async surface => {
    const f = await fixture();
    const rendered = renderMachineFirewallOpenPortsV1({ tcp: ['443'] });
    const opened = { ...f.step, ...rendered, rules: rendered.rules.split('\n').filter(line => !line.includes('# happier-opened-ports ')).join('\n') };
    const base = boundedTransitionIntent({ kind: 'closed' });
    const intent = MachineFirewallTransitionIntentV1Schema.parse(surface === 'Domain'
      ? { ...base, kind: 'preserveSsh' }
      : { ...base, kind: 'preserveSsh', caddy: {}, privateWorkloadBindings: {
        environmentId: 'data-environment', bindings: [{ ...base.caddy.privateBinding,
          exposure: { ...base.caddy.privateBinding!.exposure, requirementId: 'database', hostPort: 25432, containerPort: 5432 } }],
      } });
    const candidate = materializeMachineFirewallTransitionV1(intent, readMachineFirewallTransitionFactsV1(
      await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent))));
    if (candidate.status !== 'ready') throw new Error('Missing managed write candidate');
    await f.backend.apply(opened);
    const before = f.readEffectiveTable();
    const saved = await f.fs.readFile(f.disk(rulesPath), 'utf8');
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(materializeMachineFirewallTransitionV1(intent, native)).toEqual({ status: 'review_required',
      reason: 'required_fact_unavailable', requiredFact: 'unrepresentedFirewallPermits' });
    // A materialized candidate must also refuse at the writer if the recipe
    // opens a port after its CHECK. It cannot rely on its earlier observation.
    await expect(f.backend.apply(candidate.steps[0])).rejects.toMatchObject({ reasonCode: 'required_fact_unavailable',
      failure: { requiredFact: 'unrepresentedFirewallPermits' } });
    expect(f.readEffectiveTable()).toBe(before);
    expect(await f.fs.readFile(f.disk(rulesPath), 'utf8')).toBe(saved);
  });

  it('keeps SSH reachable on a network the computer joins after the firewall, until a person closes or limits it', async () => {
    const f = await fixture();
    await f.listenSsh('LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    const recipe = { ...f.step, id: 'owned-firewall', ...renderMachineFirewallOpenPortsV1({ tcp: ['443'] }) };
    await f.backend.apply(recipe);
    // No interface in the rule: a private network's interface does not exist yet.
    const anyInterface = /^\s*meta nfproto ipv4 tcp dport 22 accept$/m;
    expect(f.readEffectiveTable()).toMatch(anyInterface);
    const next = async (publicSsh: Parameters<typeof boundedTransitionIntent>[0], kind: 'preserveSsh' | 'retainSsh') => {
      const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...boundedTransitionIntent(publicSsh), kind, caddy: {} });
      const result = materializeMachineFirewallTransitionV1(intent, readMachineFirewallTransitionFactsV1(
        await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent))));
      if (result.status !== 'ready') throw new Error(result.requiredFact ?? result.reason);
      return result.steps[1];
    };
    expect((await next({ kind: 'closed' }, 'preserveSsh')).rules).toMatch(anyInterface);
    expect((await next({ kind: 'closed' }, 'retainSsh')).rules).not.toContain('dport 22 accept');
    const limited = await next({ kind: 'open', port: 22, sourceCidrs: ['198.51.100.0/24'] }, 'retainSsh');
    expect(limited.rules).not.toMatch(anyInterface);
    expect(limited.rules).toContain('iifname "ens18" ip saddr 198.51.100.0/24 tcp dport 22 accept');
    expect((await next({ kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0', '::/0'] }, 'retainSsh')).rules).toMatch(anyInterface);
    // SSH moved to another port: the next apply drops the old one, whoever listens there later.
    await f.listenSsh('LISTEN 0 128 0.0.0.0:2222 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    await f.backend.apply({ ...recipe, ...renderMachineFirewallOpenPortsV1({ tcp: ['443', '8443'] }) });
    expect((await next({ kind: 'closed' }, 'retainSsh')).rules).not.toMatch(/dport (?:22|2222) accept/);
    await f.listenSsh('LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    await f.backend.apply(recipe);
    await f.backend.apply(limited);
    await f.backend.apply(recipe);
    expect(f.readEffectiveTable()).not.toMatch(anyInterface);
  });

  it('does not let a retained opened-port declaration defeat a reviewed SSH closure', () => {
    const intent = boundedTransitionIntent({ kind: 'closed' });
    const candidate = materializeMachineFirewallTransitionV1(intent, { status: 'available', ownedTable: 'present',
      externalInterfaces: ['ens18'], privateInterfaces: [{ providerId: 'selected-provider', networkIdentity: 'selected-network',
        hostAddress: '100.96.0.4', interfaceName: 'tun42' }], openedPorts: { tcp: ['22'] },
      retainedSshEndpoints: [{ interfaceName: 'ens18', hostAddress: '0.0.0.0', port: 22, sourceCidrs: ['0.0.0.0/0'] }] });
    expect(candidate).toEqual({ status: 'review_required', reason: 'ssh_open_port_conflict' });
  });

  it('keeps reviewed private database publications alongside Caddy through a later Domain reconciliation', async () => {
    const f = await fixture();
    const base = boundedTransitionIntent({ kind: 'closed' });
    const publication = { environmentId: 'data-environment', bindings: [{
      exposure: { requirementId: 'database', hostAddress: '100.96.0.4', hostPort: 25432,
        containerPort: 5432, protocol: 'tcp', exposure: 'privateNetwork',
        providerId: 'selected-provider', networkIdentity: 'selected-network' },
      interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'],
    }] };
    const publish = MachineFirewallTransitionIntentV1Schema.parse({ ...base, privateWorkloadBindings: publication });
    const apply = async (intent: typeof base) => {
      const facts = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
      const lowered = materializeMachineFirewallTransitionV1(intent, facts);
      if (lowered.status !== 'ready') throw new Error(`Unexpected publication transition ${lowered.reason}`);
      const plans = await Promise.all(lowered.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
      expect((await applyMachineSetupEffectPlans({ plans, backend: f.backend,
        onStaged: async staged => staged.planIndex === 0 ? 'continue' : 'commit' })).status).toBe('applied');
      return lowered;
    };
    await apply(publish);
    const domain = MachineFirewallTransitionIntentV1Schema.parse({ ...base, kind: 'preserveSsh' });
    const reconciled = await apply(domain);
    const table = f.readEffectiveTable()!;
    expect(table).toContain('iifname "tun42" ip saddr 100.96.0.0/16 ip daddr 100.96.0.4 tcp dport 25432 accept');
    expect(table).toContain('iifname "tun42" ip saddr 100.96.0.0/16 meta l4proto tcp ct original ip daddr 100.96.0.4 ct original proto-dst 25432 accept');
    expect(table).toContain('tcp dport 18080 accept');
    expect(table).toContain('tcp dport 443 accept');
    expect(table).toContain('ct state new ct direction original ct status dnat drop');
    expect(reconciled.steps[1].exposures).toEqual(expect.arrayContaining([publication.bindings[0]!.exposure]));
    await apply(MachineFirewallTransitionIntentV1Schema.parse({ ...base,
      privateWorkloadBindings: { environmentId: 'another-data-environment', bindings: [{ ...publication.bindings[0],
        exposure: { ...publication.bindings[0]!.exposure, requirementId: 'cache', hostPort: 26379, containerPort: 6379 } }] } }));
    await apply(MachineFirewallTransitionIntentV1Schema.parse({ ...base,
      privateWorkloadBindings: { environmentId: publication.environmentId, bindings: [] } }));
    expect(f.readEffectiveTable()).not.toContain('tcp dport 25432 accept');
    expect(f.readEffectiveTable()).toContain('tcp dport 26379 accept');
  });

  it('refuses public workload bindings at the privileged declaration boundary', () => {
    const intent = boundedTransitionIntent({ kind: 'closed' });
    expect(MachineFirewallTransitionIntentV1Schema.safeParse({ ...intent,
      privateWorkloadBindings: { environmentId: 'data-environment', bindings: [{
        exposure: intent.caddy.publicBindings![0], interfaceName: 'ens18', sourceRanges: ['0.0.0.0/0'],
      }] } }).success).toBe(false);
  });

  it('can explicitly withdraw an Environment publication after its private address disappears', async () => {
    const f = await fixture();
    const base = boundedTransitionIntent({ kind: 'closed' });
    const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...base, caddy: {},
      privateWorkloadBindings: { environmentId: 'data-environment', bindings: [{
        exposure: { requirementId: 'database', hostAddress: '100.96.0.4', hostPort: 25432,
          containerPort: 5432, protocol: 'tcp', exposure: 'privateNetwork',
          providerId: 'selected-provider', networkIdentity: 'selected-network' },
        interfaceName: 'tun42', sourceRanges: ['100.96.0.0/16'],
      }] } });
    const facts = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    const first = materializeMachineFirewallTransitionV1(intent, facts);
    if (first.status !== 'ready') throw new Error('Missing initial publication');
    await f.backend.apply(first.steps[1]);
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')] } });
    const withdrawal = MachineFirewallTransitionIntentV1Schema.parse({ ...intent,
      privateWorkloadBindings: { environmentId: 'data-environment', bindings: [] } });
    const afterDrift = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(withdrawal)));
    const withdrawn = materializeMachineFirewallTransitionV1(withdrawal, afterDrift);
    expect(withdrawn.status).toBe('ready');
    if (withdrawn.status !== 'ready') throw new Error('Explicit removal must not require the removed private interface');
    const plans = await Promise.all(withdrawn.steps.map(async step => ({
      plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }),
    })));
    expect((await applyMachineSetupEffectPlans({ plans, backend: f.backend,
      onStaged: async staged => staged.planIndex === 0 ? 'continue' : 'commit' })).status).toBe('applied');
    expect(f.readEffectiveTable()).not.toContain('25432');
  });

  it.each([
    { family: 'IPv4', ip: 'ip', nfproto: 'ipv4', wildcard: '0.0.0.0', address: '100.96.0.4', source: '100.96.0.0/16' },
    { family: 'IPv6', ip: 'ip6', nfproto: 'ipv6', wildcard: '::', address: 'fd00::4', source: 'fd00::/64' },
  ])('applies $family service exposures when nft elides source-implied family selectors', async ({ ip, nfproto, wildcard, address, source }) => {
    // Model nft's OS readback, including a redundant selector on either side
    // of the source expression. Keep selectors that still constrain a wildcard.
    const f = await fixture(undefined, table => table.split('\n').map(line =>
      /\bip6? saddr\b/.test(line) ? line.replace(/meta nfproto (ipv4|ipv6) /g, '') : line).join('\n'));
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')], tun42: [nativeInterface(address)] } });
    const base = boundedTransitionIntent({ kind: 'closed' });
    const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...base, kind: 'preserveSsh', caddy: {
      publicBindings: [{ ...base.caddy.publicBindings![0], hostAddress: wildcard }],
      privateBinding: { ...base.caddy.privateBinding, exposure: { ...base.caddy.privateBinding!.exposure, hostAddress: address },
        sourceRanges: [source] },
    } });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected service transition ${materialized.reason}`);
    const plans = await Promise.all(materialized.steps.map(async step => ({
      plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }),
    })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
    expect(await f.backend.observe(materialized.steps[1])).toMatchObject({ status: 'satisfied' });
    const table = f.readEffectiveTable()!;
    expect(table).toContain(`meta nfproto ${nfproto} tcp dport 443 accept`);
    expect(table).toContain(`meta l4proto tcp meta nfproto ${nfproto} ct original proto-dst 443 accept`);
    expect(table).toContain(`iifname "tun42" ${ip} saddr ${source} ${ip} daddr ${address} tcp dport 18080 accept`);
    expect(table).toContain(`iifname "tun42" ${ip} saddr ${source} meta l4proto tcp ct original ${ip} daddr ${address} ct original proto-dst 18080 accept`);
    // A sourced wildcard service is refused before rendering: it cannot
    // produce the redundant family/source combination raised by the review.
    const sourcedWildcard = MachineFirewallTransitionIntentV1Schema.parse({ ...intent, caddy: { ...intent.caddy,
      privateBinding: { ...intent.caddy.privateBinding, exposure: { ...intent.caddy.privateBinding!.exposure, hostAddress: wildcard } },
    } });
    expect(materializeMachineFirewallTransitionV1(sourcedWildcard, native)).toEqual({ status: 'review_required', reason: 'plan_changed' });
  });

  it('observes wildcard SSH bindings on every actual non-default interface in both families', async () => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('2001:db8::4')],
      secondary: [nativeInterface('192.0.2.9'), nativeInterface('2001:db8:2::9')],
      tun42: [nativeInterface('100.96.0.4')], bridgeA: [nativeInterface('172.28.0.1')] } });
    await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n',
      'LISTEN 0 128 [::]:2206 [::]:* users:(("sshd",pid=412,fd=4))\n');
    const intent = boundedTransitionIntent({ kind: 'closed' });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(native).toMatchObject({ status: 'available', externalInterfaces: ['ens18'] });
    if (native.status !== 'available') throw new Error('Missing actual native facts');
    expect(native.retainedSshEndpoints).toEqual(expect.arrayContaining([
      { interfaceName: 'secondary', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
      { interfaceName: 'secondary', hostAddress: '::', port: 2206, sourceCidrs: ['::/0'] },
      { interfaceName: 'bridgeA', hostAddress: '0.0.0.0', port: 2205, sourceCidrs: ['0.0.0.0/0'] },
    ]));
    expect(f.calls.some(call => call.args.includes('-f') || call.executable === 'systemctl' && call.args[0] !== 'show')).toBe(false);
  });

  it('closes undeclared non-SSH secondary host/published ingress while leaving ordinary container egress and inter-bridge forwarding outside the denial scope', async () => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')],
      secondary: [nativeInterface('192.0.2.9'), nativeInterface('2001:db8:2::9')],
      tun42: [nativeInterface('100.96.0.4')], bridgeA: [nativeInterface('172.28.0.1')], bridgeB: [nativeInterface('172.29.0.1')] } });
    await f.listenNonSsh('LISTEN 0 128 192.0.2.9:9090 0.0.0.0:* users:(("service-proxy",pid=413,fd=3))\n'
      + 'LISTEN 0 128 192.0.2.9:19090 0.0.0.0:* users:(("service-proxy",pid=413,fd=4))\n');
    // There are NO SSH endpoints. Endpoint-specific SSH drops cannot satisfy
    // this Machine closure; host9090/published19090->container9090 are undeclared.
    const intent = boundedTransitionIntent({ kind: 'closed' });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(native).toMatchObject({ status: 'available', retainedSshEndpoints: [] });
    expect(f.calls.filter(call => call.executable === 'ss')).toHaveLength(3);
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected materialization ${materialized.reason}`);
    const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      const table = f.readEffectiveTable()!;
      const inputRows = table.split('  chain input {')[1]!.split('  chain forward {')[0]!.split('\n').map(line => line.trim());
      const forwardRows = table.split('  chain forward {')[1]!.split('\n').map(line => line.trim());
      expect(inputRows).toContain('ct state new drop');
      expect(inputRows).toContain('ct state established,related accept');
      expect(inputRows).toContain('iifname "lo" accept');
      expect(inputRows).toContain('ip6 saddr fe80::/10 udp dport 546 accept');
      expect(forwardRows).toContain('ct state new ct direction original ct status dnat drop');
      const drops = forwardRows.filter(line => line.endsWith(' drop'));
      expect(drops.length).toBeGreaterThan(0);
      // This is a deciding native OUTPUT contract, not a fake packet engine:
      // every forward denial needs DNAT. Ordinary source-NAT egress/direct
      // inter-bridge traffic do not match. This tests the current Docker scope,
      // not arbitrary routed DNAT; packet delivery is the existing Lima gate.
      expect(drops).toEqual(['ct state new ct direction original ct status dnat drop']);
      expect(forwardRows).toContain('ct state established,related accept');
      expect(table).not.toContain('tcp dport 9090 accept');
      expect(table).not.toContain('ct original proto-dst 19090 accept');
      expect(table).toContain('iifname "tun42" ip saddr 100.96.0.0/16 ip daddr 100.96.0.4 tcp dport 18080 accept');
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
  });

  it('keeps an explicitly public concrete secondary Caddy binding without reclassifying it by the default-route interface', async () => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')], secondary: [nativeInterface('192.0.2.9')], tun42: [nativeInterface('100.96.0.4')] } });
    const base = boundedTransitionIntent({ kind: 'closed' });
    const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...base, caddy: { ...base.caddy,
      publicBindings: [{ ...base.caddy.publicBindings![0], hostAddress: '192.0.2.9' }] } });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected materialization ${materialized.reason}`);
    const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      const table = f.readEffectiveTable()!;
      expect(table.split('\n').map(line => line.trim())).toContain('ip daddr 192.0.2.9 tcp dport 443 accept');
      expect(table.split('\n').map(line => line.trim())).toContain('meta l4proto tcp ct original ip daddr 192.0.2.9 ct original proto-dst 443 accept');
      expect(table).not.toContain('iifname "ens18" ip daddr 192.0.2.9 tcp dport 443 accept');
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
  });

  it.each(['open', 'closed'] as const)('enforces the exact observed SSH scope on a non-default interface through A and FINAL %s', async desired => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')],
      secondary: [nativeInterface('192.0.2.9')], tun42: [nativeInterface('100.96.0.4')] } });
    await f.listenSsh('LISTEN 0 128 192.0.2.9:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    const allow = 'iifname "secondary" ip daddr 192.0.2.9 ip saddr 198.51.100.0/24 tcp dport 2205 accept';
    await f.backend.apply(MachineRecipeStepV1Schema.parse({ ...f.step,
      rules: rules.replace('    ct state new drop', `    ${allow}\n    ct state new drop`) }));
    const match = (left: unknown, right: unknown) => ({ match: { op: '==', left, right } });
    f.setNativePolicy({ nftables: [
      { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'drop' } },
      { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
        match({ meta: { key: 'iifname' } }, 'secondary'),
        match({ payload: { protocol: 'ip', field: 'daddr' } }, '192.0.2.9'),
        match({ payload: { protocol: 'ip', field: 'saddr' } }, { prefix: { addr: '198.51.100.0', len: 24 } }),
        match({ payload: { protocol: 'tcp', field: 'dport' } }, 2205), { accept: null },
      ] } },
    ] });
    const intent = boundedTransitionIntent(desired === 'closed' ? { kind: 'closed' }
      : { kind: 'open', port: 2299, sourceCidrs: ['0.0.0.0/0'] });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(native).toMatchObject({ status: 'available', ownedTable: 'present', externalInterfaces: ['ens18'],
      retainedSshEndpoints: [{ interfaceName: 'secondary', hostAddress: '192.0.2.9', port: 2205, sourceCidrs: ['198.51.100.0/24'] }] });
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected materialization ${materialized.reason}`);
    const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      const table = f.readEffectiveTable()!;
      const inputRules = table.split('  chain input {')[1]!.split('  chain forward {')[0]!.split('\n').map(line => line.trim());
      expect(inputRules).toContain('ct state new drop');
      const deny = 'ct state new drop';
      const retained = staged.planIndex === 0 || desired === 'open';
      expect(table.includes(allow)).toBe(retained);
      if (retained) expect(table.indexOf(allow)).toBeLessThan(table.indexOf(deny));
      expect(table.indexOf('ct state established,related accept')).toBeLessThan(table.indexOf(deny));
      expect(table).not.toContain('tcp dport 2205 drop'); // No secondary per-endpoint mechanism.
      expect(table).not.toContain('ip saddr 0.0.0.0/0 tcp dport 2205 accept');
      expect(table).not.toContain('tcp dport 2299 accept');
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
  });

  it('refuses overlapping Caddy and ensured fresh-firewall scalar SSH scopes before native APPLY even with no live SSH listener', async () => {
    const f = await fixture();
    const base = boundedTransitionIntent({ kind: 'open', port: 443, sourceCidrs: ['198.51.100.0/24'] });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(base)));
    expect(native).toMatchObject({ status: 'available', ownedTable: 'absent', retainedSshEndpoints: [] });
    expect(materializeMachineFirewallTransitionV1(base, native)).toEqual({ status: 'review_required', reason: 'plan_changed' });
    expect(f.readEffectiveTable()).toBeUndefined();
    expect(f.calls.some(call => call.args.includes('-f') || call.executable === 'systemctl' && call.args[0] !== 'show')).toBe(false);
  });

  it.each(['open', 'closed'] as const)('retains every observed fresh-firewall SSH endpoint in A and materializes exact FINAL %s', async desired => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('2001:db8::4')], tun42: [nativeInterface('100.96.0.4')] } });
    await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n',
      'LISTEN 0 128 [::]:2206 [::]:* users:(("sshd",pid=412,fd=4))\n');
    const intent = boundedTransitionIntent(desired === 'closed' ? { kind: 'closed' }
      : { kind: 'open', port: 2299, sourceCidrs: ['198.51.100.0/24'] });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(native).toMatchObject({ status: 'available', ownedTable: 'absent' });
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected materialization ${materialized.reason}`);
    const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      const table = f.readEffectiveTable()!;
      const keepObserved = staged.planIndex === 0 || desired === 'open';
      expect(table.includes('iifname "ens18" ip saddr 0.0.0.0/0 tcp dport 2205 accept')).toBe(keepObserved);
      expect(table.includes('iifname "tun42" ip saddr 0.0.0.0/0 tcp dport 2205 accept')).toBe(keepObserved);
      expect(table.includes('iifname "ens18" ip6 saddr ::/0 tcp dport 2206 accept')).toBe(keepObserved);
      expect(table.includes('iifname "ens18" ip saddr 198.51.100.0/24 tcp dport 2299 accept')).toBe(staged.planIndex === 1 && desired === 'open');
      expect(table).not.toContain('ip6 saddr ::/0 tcp dport 2299 accept');
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
  });

  it.each(['same address', 'wildcard', 'previously closed', 'other address', 'other family', 'other port'] as const)(
    'materializes disjoint scopes and refuses conflicting SSH/service scope for %s binding', async scope => {
      const f = await fixture();
      f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('10.10.0.99'), nativeInterface('2001:db8::4')], tun42: [nativeInterface('100.96.0.4')] } });
      const sshAddress = scope === 'wildcard' || scope === 'other family' ? '0.0.0.0' : '10.10.0.4';
      await f.listenSsh(`LISTEN 0 128 ${sshAddress}:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n`);
      if (scope === 'previously closed') {
        await f.backend.apply(f.step);
        f.setNativePolicy({ nftables: [{ chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'drop' } }] });
      }
      const base = boundedTransitionIntent({ kind: 'closed' });
      const intent = MachineFirewallTransitionIntentV1Schema.parse({ ...base, caddy: { ...base.caddy,
        publicBindings: [{ ...base.caddy.publicBindings![0],
          hostAddress: scope === 'other address' ? '10.10.0.99' : scope === 'other family' ? '2001:db8::4' : '10.10.0.4',
          hostPort: scope === 'other port' ? 443 : 22 }] } });
      const before = f.calls.length;
      const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
      expect(native.status).toBe('available');
      const materialized = materializeMachineFirewallTransitionV1(intent, native);
      if (scope === 'same address' || scope === 'wildcard' || scope === 'previously closed') {
        expect(materialized).toEqual({ status: 'review_required', reason: 'plan_changed' });
        expect(f.readEffectiveTable()).toBe(scope === 'previously closed' ? rules : undefined);
        expect(f.calls.slice(before).some(call => call.args.includes('-f') || call.executable === 'systemctl' && call.args[0] !== 'show')).toBe(false);
      } else {
        if (materialized.status !== 'ready') throw new Error(`Disjoint scope refused: ${materialized.reason}`);
        const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
        const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend,
          onStaged: async staged => { expect(await staged.verifyNative()).toBe(true); return staged.planIndex === 0 ? 'continue' : 'commit'; } });
        expect(result.status).toBe('applied');
      }
    });

  it('keeps every pre-existing concrete SSH address, port, interface and source scope during Domain reconciliation despite closed metadata', async () => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('2001:db8::4')], tun42: [nativeInterface('100.96.0.4')] } });
    await f.listenSsh('LISTEN 0 128 10.10.0.4:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n',
      'LISTEN 0 128 [2001:db8::4]:2206 [::]:* users:(("sshd",pid=412,fd=4))\n');
    const original = { ...f.step, rules: rules.replace('    ct state new drop',
      '    iifname "ens18" ip daddr 10.10.0.4 ip saddr 198.51.100.0/24 tcp dport 2205 accept\n'
      + '    iifname "ens18" ip6 daddr 2001:db8::4 ip6 saddr 2001:db8:abcd::/48 tcp dport 2206 accept\n    ct state new drop') };
    await f.backend.apply(original);
    // Native `nft -j list table` response, not a mock of policy interpretation.
    const match = (left: unknown, right: unknown) => ({ match: { op: '==', left, right } });
    const nativeRule = (family: 'ip' | 'ip6', address: string, port: number, source: string, length: number) => ({ rule: {
      family: 'inet', table: 'happier', chain: 'input', expr: [
        match({ meta: { key: 'iifname' } }, 'ens18'),
        match({ payload: { protocol: family, field: 'daddr' } }, address),
        match({ payload: { protocol: family, field: 'saddr' } }, { prefix: { addr: source, len: length } }),
        match({ payload: { protocol: 'tcp', field: 'dport' } }, port), { accept: null },
      ],
    } });
    f.setNativePolicy({ nftables: [{ chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'drop' } },
      nativeRule('ip', '10.10.0.4', 2205, '198.51.100.0', 24), nativeRule('ip6', '2001:db8::4', 2206, '2001:db8:abcd::', 48)] });
    const intent = { ...boundedTransitionIntent({ kind: 'closed' }), kind: 'preserveSsh' as const };
    const observation = await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent));
    const native = readMachineFirewallTransitionFactsV1(observation);
    expect(native).toMatchObject({ status: 'available', ownedTable: 'present', retainedSshEndpoints: [
      { interfaceName: 'ens18', hostAddress: '10.10.0.4', port: 2205, sourceCidrs: ['198.51.100.0/24'] },
      { interfaceName: 'ens18', hostAddress: '2001:db8::4', port: 2206, sourceCidrs: ['2001:db8:abcd::/48'] },
    ] });
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected native materialization ${materialized.reason}`);
    const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      const table = f.readEffectiveTable()!;
      expect(table).toContain('iifname "ens18" ip daddr 10.10.0.4 ip saddr 198.51.100.0/24 tcp dport 2205 accept');
      expect(table).toContain('iifname "ens18" ip6 daddr 2001:db8::4 ip6 saddr 2001:db8:abcd::/48 tcp dport 2206 accept');
      expect(table).not.toContain('tcp dport 2299 accept');
      expect(table).not.toContain('ip saddr 0.0.0.0/0 tcp dport 2205 accept');
      expect(table).not.toContain('ip6 saddr ::/0 tcp dport 2206 accept');
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
  });

  it('replaces an owned narrow SSH scope in FINAL and retains it during the first stage', async () => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.0.2.4')] } });
    await f.listenSsh('LISTEN 0 128 10.0.2.4:22 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n');
    const narrow = 'iifname "ens18" ip daddr 10.0.2.4 ip saddr 10.0.2.0/24 tcp dport 22 accept';
    const widened = 'iifname "ens18" ip daddr 10.0.2.4 ip saddr 0.0.0.0/0 tcp dport 22 accept';
    await f.backend.apply({ ...f.step, rules: rules.replace('    ct state new drop', `    ${narrow}\n    ct state new drop`) });
    const match = (left: unknown, right: unknown) => ({ match: { op: '==', left, right } });
    f.setNativePolicy({ nftables: [
      { chain: { family: 'inet', table: 'happier', name: 'input', type: 'filter', hook: 'input', policy: 'drop' } },
      { rule: { family: 'inet', table: 'happier', chain: 'input', expr: [
        match({ meta: { key: 'iifname' } }, 'ens18'),
        match({ payload: { protocol: 'ip', field: 'daddr' } }, '10.0.2.4'),
        match({ payload: { protocol: 'ip', field: 'saddr' } }, { prefix: { addr: '10.0.2.0', len: 24 } }),
        match({ payload: { protocol: 'tcp', field: 'dport' } }, 22), { accept: null },
      ] } },
    ] });
    const intent = { ...boundedTransitionIntent({ kind: 'open', port: 22, sourceCidrs: ['0.0.0.0/0'] }), caddy: {} };
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(native).toMatchObject({ status: 'available', ownedTable: 'present', retainedSshEndpoints: [
      { interfaceName: 'ens18', hostAddress: '10.0.2.4', port: 22, sourceCidrs: ['10.0.2.0/24'] },
    ] });
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected native materialization ${materialized.reason}`);
    expect(materialized.steps[0].rules).toContain(narrow);
    expect(materialized.steps[1].rules).toContain(widened);
    const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      expect(f.readEffectiveTable()?.includes(narrow)).toBe(staged.planIndex === 0);
      expect(f.readEffectiveTable()?.includes(widened)).toBe(staged.planIndex === 1);
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
  });

  it('keeps fresh IPv4 and IPv6 SSH listeners on their actual ports through Domain FINAL despite closed metadata', async () => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4'), nativeInterface('2001:db8::4')], tun42: [nativeInterface('100.96.0.4')] } });
    await f.listenSsh('LISTEN 0 128 0.0.0.0:2205 0.0.0.0:* users:(("sshd",pid=412,fd=3))\n',
      'LISTEN 0 128 [::]:2206 [::]:* users:(("sshd",pid=412,fd=4))\n');
    const intent = { ...boundedTransitionIntent({ kind: 'closed' }), kind: 'preserveSsh' as const };
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    const materialized = materializeMachineFirewallTransitionV1(intent, native);
    if (materialized.status !== 'ready') throw new Error(`Unexpected materialization ${materialized.reason}`);
    for (const step of materialized.steps) {
      expect(step.rules).toContain('tcp dport 2205 accept');
      expect(step.rules).toContain('tcp dport 2206 accept');
    }
    const plans = await Promise.all(materialized.steps.map(async step => ({ plan: await checkMachineSetupEffectPlan({ basis, steps: [step], backend: f.backend }) })));
    const result = await applyMachineSetupEffectPlans({ plans, backend: f.backend, onStaged: async staged => {
      expect(await staged.verifyNative()).toBe(true);
      const table = f.readEffectiveTable()!;
      for (const permit of [
        'iifname "ens18" ip saddr 0.0.0.0/0 tcp dport 2205 accept',
        'iifname "tun42" ip saddr 0.0.0.0/0 tcp dport 2205 accept',
        'iifname "ens18" ip6 saddr ::/0 tcp dport 2206 accept',
      ]) {
        expect(table).toContain(permit);
        expect(table.indexOf(permit)).toBeLessThan(table.indexOf('ct state new drop'));
      }
      expect(table).not.toContain('tcp dport 22 accept');
      return staged.planIndex === 0 ? 'continue' : 'commit';
    } });
    expect(result.status).toBe('applied');
  });

  it('returns a fresh-review outcome before any native mutation when the actual private interface exceeds the reviewed binding', async () => {
    const f = await fixture();
    f.setNetwork({ interfaces: { ens18: [nativeInterface('10.10.0.4')], actualTunnel: [nativeInterface('100.96.0.4')] } });
    const intent = boundedTransitionIntent({ kind: 'closed' });
    const native = readMachineFirewallTransitionFactsV1(await f.backend.observe(createMachineFirewallTransitionObservationStepV1(intent)));
    expect(native).toMatchObject({ status: 'available', privateInterfaces: [{ interfaceName: 'actualTunnel' }] });
    expect(materializeMachineFirewallTransitionV1(intent, native)).toEqual({ status: 'review_required', reason: 'plan_changed' });
    expect(f.readEffectiveTable()).toBeUndefined();
    expect(f.calls.some(call => call.args.includes('-f') || call.executable === 'systemctl' && call.args[0] !== 'show')).toBe(false);
  });
});

it('recognises its own rules on a computer where nft prints protocols as numbers', async () => {
 const f = await fixture(undefined, table => table.replace(/l4proto tcp/g, 'l4proto 6').replace(/l4proto udp/g, 'l4proto 17'));
 const step = { ...f.step, rules: f.step.rules.replace('    ct direction original', `    meta l4proto tcp ct original proto-dst 443 accept
    meta l4proto udp ct original proto-dst 53 accept
    ct direction original`) };
 await f.backend.apply(step);
 expect(await f.backend.observe(step)).toMatchObject({ status: 'satisfied' });
});

it('leaves rules somebody else added to its table alone and says they are not readable', async () => {
 const f = await fixture();
 await f.backend.apply(f.step);
 const unmanaged = f.readEffectiveTable()!.replace('    iifname "lo" accept', '    iifname "lo" accept\n    udp dport 27015 accept');
 await f.backend.apply({ ...f.step, rules: unmanaged });
 const observation = await f.backend.observe(createMachineFirewallTransitionObservationStepV1(boundedTransitionIntent({ kind: 'closed' })));
 expect(readMachineFirewallTransitionFactsV1(observation)).toMatchObject({ status: 'unavailable' });
 expect(f.readEffectiveTable()).toBe(unmanaged);
});
