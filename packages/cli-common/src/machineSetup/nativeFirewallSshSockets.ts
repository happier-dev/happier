import { basename } from 'node:path';
import { isIP } from 'node:net';
import { readlink } from 'node:fs/promises';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { MachineSetupEffectError } from './index.js';
import { assertProtectedNativeTarget } from './nativeFileSafety.js';

type NativeOutput = (executable: string, args: readonly string[]) => Promise<string>;
export type NativeTcpListener = Readonly<{
    hostAddress: string; port: number; family: 4 | 6; ssh: boolean | null; interfaceName?: string; protocol?: 'tcp' | 'udp'; name?: string;
}>;

export function parseNativeListenerAddress(value: string, family: 4 | 6, allowScope = false) {
    const colon = value.lastIndexOf(':');
    const raw = value.slice(0, colon).replace(/^\[|\]$/g, '');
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
    includeNonSsh?: boolean;
    includeUdp?: boolean;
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
                if (name === 'sshd' || pid === 1 && name === 'systemd') await verifyExecutable(executable);
                return name;
            })();
            executables.set(pid, pending);
        }
        return pending;
    };
    const queries = ([4, 6] as const).flatMap(family => (options.includeUdp ? ['tcp', 'udp'] as const : ['tcp'] as const).map(protocol => ({ family, protocol })));
    const families = await Promise.all(queries.map(async ({ family, protocol }) => {
        const sockets = await output('ss', [`-${family}`, '-H', protocol === 'udp' ? identify ? '-lunp' : '-lun' : identify ? '-ltnp' : '-ltn']);
        return Promise.all(sockets.split('\n').filter(value => value.trim()).map(async line => {
            const columns = line.trim().split(/\s+/);
            if (columns[0] !== (protocol === 'udp' ? 'UNCONN' : 'LISTEN') || columns.length < 5) throw new MachineSetupEffectError('required_fact_unavailable');
            const local = columns[3]!;
            const address = strictIdentity ? undefined : parseNativeListenerAddress(local, family, true);
            const owners = protocol === 'tcp' && identify && (!address || options.identifyAddress?.(address.hostAddress) !== false)
                ? [...line.matchAll(/\("[^"]+",pid=(\d+),fd=\d+\)/g)].map(match => Number(match[1])) : [];
            const identities = await Promise.all(owners.map(async pid => {
                try {
                    const name = await executableName(pid);
                    return name === 'sshd' || pid === 1 && name === 'systemd' && await socketSsh(local);
                } catch (error) {
                    if (strictIdentity) throw error;
                    return null;
                }
            }));
            const known = protocol === 'udp' ? false : identities.includes(true) ? true : !identities.length || identities.includes(null) ? null : false;
            // The firewall always lets loopback through, so an unknown owner there cannot cost anyone their SSH access.
            const ssh = strictIdentity && known === null && !owners.length
                && isLoopbackHostname(parseNativeListenerAddress(local, family, true).hostAddress) ? false : known;
            if (strictIdentity && ssh === null) throw new MachineSetupEffectError('required_fact_unavailable');
            return strictIdentity && !ssh && !options.includeNonSsh ? null
                : { ...(address ?? parseNativeListenerAddress(local, family, !ssh)), family, ssh, ...(options.includeUdp ? { protocol, ...(line.match(/users:\(\("([^"]+)"/)?.[1] ? { name: line.match(/users:\(\("([^"]+)"/)![1] } : {}) } : {}) };
        }));
    }));
    return families.flat().filter(listener => listener !== null);
}

/** Resolve PID 1's listeners through their actual socket/service association.
 * Socket activation can hold SSH open while no sshd process exists yet. */
export function nativeSocketSshReader(output: NativeOutput, verifyExecutable = (path: string): Promise<unknown> => assertProtectedNativeTarget(path, 0, true)) {
    let sockets: Promise<string> | undefined;
    const services = new Map<string, Promise<boolean>>();
    const address = (value: string) => {
        const colon = value.lastIndexOf(':');
        const host = value.slice(0, colon).replace(/^\[|\]$/g, '');
        return { host: isIP(host) === 6 ? new URL(`http://[${host}]`).hostname : host, port: value.slice(colon + 1) };
    };
    return async (local: string): Promise<boolean> => {
        sockets ??= output('systemctl', ['list-sockets', '--all', '--no-legend', '--no-pager', '--full']);
        const expected = address(local);
        let matched = false;
        for (const line of (await sockets).split('\n').filter(value => value.trim())) {
            const columns = line.trim().split(/\s+/);
            const socket = columns.at(-2), service = columns.at(-1);
            if (!socket?.endsWith('.socket')) throw new MachineSetupEffectError('required_fact_unavailable');
            const actual = address(columns[0]!);
            if (actual.host !== expected.host || actual.port !== expected.port) continue;
            matched = true;
            if (service === '-') continue;
            if (!service?.endsWith('.service')) throw new MachineSetupEffectError('required_fact_unavailable');
            let ssh = services.get(service);
            if (!ssh) {
                ssh = (async () => {
                    const value = await output('systemctl', ['show', '--property=ExecStart', '--', service]);
                    const executable = /^ExecStart=\{\s*path=([^\s;]+)\s*;/m.exec(value)?.[1];
                    if (!executable) throw new MachineSetupEffectError('required_fact_unavailable');
                    if (basename(executable) !== 'sshd') return false;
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
