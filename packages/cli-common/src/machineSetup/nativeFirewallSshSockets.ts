import { basename } from 'node:path';
import { isIP } from 'node:net';
import { readlink } from 'node:fs/promises';
import { MachineSetupEffectError } from './index.js';
import { assertProtectedNativeTarget } from './nativeFileSafety.js';

const sshPrograms = /^(?:sshd|sshd-session|dropbear)$/;
type NativeOutput = (executable: string, args: readonly string[]) => Promise<string>;
export type NativeTcpListener = Readonly<{
    hostAddress: string; port: number; family: 4 | 6; ssh: boolean | null; interfaceName?: string; protocol?: 'tcp' | 'udp'; name?: string;
}>;

export function parseNativeListenerAddress(value: string, family: 4 | 6, allowScope = false) {
    const colon = value.lastIndexOf(':');
    // `ss` writes the network after the bracket ([fd7a::1]%tailscale0) or inside it.
    const raw = value.slice(0, colon).replace(/[[\]]/g, '');
    const [address, interfaceName, ...extra] = raw.split('%');
    const hostAddress = address === '*' ? family === 4 ? '0.0.0.0' : '::' : address!;
    const port = Number(value.slice(colon + 1));
    if (colon < 1 || extra.length > 0 || interfaceName !== undefined && !(allowScope && interfaceName)
        || isIP(hostAddress) !== family || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new MachineSetupEffectError('required_fact_unavailable');
    }
    return { hostAddress, port, ...(interfaceName ? { interfaceName } : {}) };
}

/** The same kernel socket and executable proof feeds reachability review and Security. */
export async function readNativeTcpListeners(output: NativeOutput, options: Readonly<{
    readExecutable?: (pid: number) => Promise<string>;
    assertExecutable?: (path: string) => Promise<unknown>;
    scope?: 'listeners' | 'identity' | 'strict-ssh';
    /** Every open port, TCP and UDP, with the program that uses it. */
    census?: boolean;
    identifyAddress?: (hostAddress: string) => boolean;
}> = {}): Promise<NativeTcpListener[]> {
    const identify = options.scope !== 'listeners';
    const strictIdentity = options.scope === 'strict-ssh';
    const getExecutable = options.readExecutable ?? (pid => readlink(`/proc/${pid}/exe`));
    const verifyExecutable = options.assertExecutable ?? (path => assertProtectedNativeTarget(path, 0, true));
    const socketSsh = nativeSocketSshReader(output, verifyExecutable);
    const executables = new Map<number, Promise<string>>();
    const executableName = (pid: number): Promise<string> => {
        let pending = executables.get(pid);
        if (!pending) {
            pending = (async () => {
                const executable = await getExecutable(pid);
                const name = basename(executable.replace(/ \(deleted\)$/, ''));
                if (sshPrograms.test(name) || pid === 1 && name === 'systemd') await verifyExecutable(executable);
                return name;
            })();
            executables.set(pid, pending);
        }
        return pending;
    };
    /** SSH behind a listener that nothing above recognises: the port people are connected through now. */
    const connectedSshPorts = async (): Promise<Set<number>> => {
        const ports = new Set<number>();
        for (const line of (await output('ss', ['-H', '-tnp', 'state', 'established'])).split('\n')) {
            const pids = [...line.matchAll(/\("(?:sshd|sshd-session|dropbear)",pid=(\d+),fd=\d+\)/g)].map(match => Number(match[1]));
            const names = await Promise.all(pids.map(pid => executableName(pid).catch(() => '')));
            const port = Number(/:(\d+)$/.exec(line.trim().split(/\s+/)[2] ?? '')?.[1]);
            if (port && names.some(name => sshPrograms.test(name))) ports.add(port);
        }
        return ports;
    };
    const queries = ([4, 6] as const).flatMap(family => (options.census ? ['tcp', 'udp'] as const : ['tcp'] as const).map(protocol => ({ family, protocol })));
    const families = await Promise.all(queries.map(async ({ family, protocol }) => {
        const sockets = await output('ss', [`-${family}`, '-H', protocol === 'udp' ? identify ? '-lunp' : '-lun' : identify ? '-ltnp' : '-ltn']);
        return Promise.all(sockets.split('\n').filter(value => value.trim()).map(async line => {
            const columns = line.trim().split(/\s+/);
            if (columns[0] !== (protocol === 'udp' ? 'UNCONN' : 'LISTEN') || columns.length < 5) throw new MachineSetupEffectError('required_fact_unavailable');
            const local = columns[3]!;
            const programs = [...line.matchAll(/\("([^"]+)",pid=(\d+),fd=\d+\)/g)].map(match => ({ name: match[1]!, pid: Number(match[2]) }));
            const address = strictIdentity ? undefined : parseNativeListenerAddress(local, family, true);
            const owners = protocol === 'tcp' && identify && (!address || options.identifyAddress?.(address.hostAddress) !== false)
                ? programs : [];
            const identities = await Promise.all(owners.map(async ({ name: program, pid }) => {
                try {
                    const name = await executableName(pid);
                    return sshPrograms.test(name) || pid === 1 && name === 'systemd' && await socketSsh(local, family);
                } catch (error) {
                    // Another program that can't be identified is no reason to stop.
                    if (strictIdentity && (pid === 1 || sshPrograms.test(program))) throw error;
                    return null;
                }
            }));
            const ssh = protocol === 'udp' ? false : identities.includes(true) ? true : !identities.length || identities.includes(null) ? null : false;
            // A process may rename its main thread, so its executable names the program.
            const name = options.census && programs[0] ? await executableName(programs[0].pid).catch(() => programs[0]!.name) : undefined;
            return { ...(address ?? parseNativeListenerAddress(local, family, !ssh)), family, ssh,
                ...((strictIdentity || options.scope === 'identity' && !options.census) && family === 6 && local.startsWith('*:')
                    ? { dualStack: true } : {}),
                ...(options.census ? { protocol, ...(name ? { name } : {}) } : {}) };
        }));
    }));
    const listeners = families.flat();
    // One socket can serve both families; ss lists it once, under IPv6, as `*`.
    listeners.push(...listeners.filter(listener => listener.dualStack).map(listener => ({ ...listener, hostAddress: '0.0.0.0', family: 4 as const })));
    if (strictIdentity && !listeners.some(listener => listener.ssh)) {
        const connected = await connectedSshPorts();
        for (const listener of listeners) if (listener.protocol !== 'udp' && connected.has(listener.port)) listener.ssh = true;
    }
    return listeners.filter(listener => !strictIdentity || listener.ssh || options.census).map(({ dualStack: _dualStack, ...listener }) => listener);
}

/** Resolve PID 1's listeners through their actual socket/service association.
 * Socket activation can hold SSH open while no sshd process exists yet. */
export function nativeSocketSshReader(output: NativeOutput, verifyExecutable = (path: string): Promise<unknown> => assertProtectedNativeTarget(path, 0, true)) {
    let sockets: Promise<string> | undefined;
    const services = new Map<string, Promise<boolean>>();
    const address = (value: string, family: 4 | 6 = 4) => {
        const colon = value.lastIndexOf(':');
        const named = value.slice(0, colon).replace(/^\[|\]$/g, '');
        const host = named === '*' ? family === 4 ? '0.0.0.0' : '::' : named;
        return { host: isIP(host) === 6 ? new URL(`http://[${host}]`).hostname : host, port: value.slice(colon + 1) };
    };
    return async (local: string, family: 4 | 6): Promise<boolean> => {
        sockets ??= output('systemctl', ['list-sockets', '--all', '--no-legend', '--no-pager', '--full']);
        const expected = address(local, family);
        let matched = false;
        for (const line of (await sockets).split('\n').filter(value => value.trim())) {
            const columns = line.trim().split(/\s+/);
            const at = columns.map(column => column.endsWith('.socket')).lastIndexOf(true);
            if (at < 1) throw new MachineSetupEffectError('required_fact_unavailable');
            // A socket that starts one service per connection names no service, or the running ones.
            // Its unit is a template, whose command systemd shows for any instance.
            const activated = columns[at + 1] ?? '-', perConnection = activated === '-' || activated.includes('@');
            const service = perConnection ? `${columns[at]!.slice(0, -'.socket'.length)}@happier.service` : activated;
            const actual = address(columns[0]!);
            if (actual.host !== expected.host || actual.port !== expected.port) continue;
            matched = true;
            if (!service.endsWith('.service')) throw new MachineSetupEffectError('required_fact_unavailable');
            let ssh = services.get(service);
            if (!ssh) {
                ssh = (async () => {
                    const value = await output('systemctl', ['show', '--property=ExecStart', '--', service]);
                    const executable = /^ExecStart=\{\s*path=([^\s;]+)\s*;/m.exec(value)?.[1];
                    if (!executable && perConnection) return false;
                    if (!executable) throw new MachineSetupEffectError('required_fact_unavailable');
                    if (!sshPrograms.test(basename(executable))) return false;
                    await verifyExecutable(executable);
                    return true;
                })();
                services.set(service, ssh);
            }
            if (await ssh) return true;
        }
        if (!matched) throw new MachineSetupEffectError('required_fact_unavailable');
        return false;
    };
}
