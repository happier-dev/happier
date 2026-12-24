import { createServer, isIP } from 'node:net';
import type { NativeCaddyContainerResult, NativeCaddyFirewallExposure } from './nativeCaddy.js';
import { readDockerPublications } from './dockerPublications.js';
import type { MachineSetupNativeCommandResult } from './nativeBackend.js';

type Result = Readonly<{ status: 'ready' }> | Extract<NativeCaddyContainerResult, { status: 'unavailable' }>;
type HostListener = Readonly<{ address: string; port: number; name?: string }>;
const conflict = (port: number, owner?: string): Result => ({ status: 'unavailable', reason: 'foreign_effect_conflict', details: {
    failure: { kind: 'native_observation_unavailable', reason: 'port_in_use', requiredFact: 'caddyPublishedBindings',
        stepId: 'caddy-public-port', port },
    remedy: owner
        ? `TCP port ${port} is already in use by ${owner}. Move or stop it if you manage it, or use Tunnel ingress, then review the Domain again.`
        : `TCP port ${port} is already in use. Identify its listener on this Machine, then free the port or use Tunnel ingress and review the Domain again.`,
} });

function observedName(value: unknown): string | undefined {
    return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value) ? value : undefined;
}

function overlaps(left: string, right: string): boolean {
    return left === right || isIP(left) === isIP(right)
        && (left === '::' || right === '::' || left === '0.0.0.0' || right === '0.0.0.0');
}

async function occupied(binding: NativeCaddyFirewallExposure, signal?: AbortSignal): Promise<boolean | undefined> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
        const socket = createServer();
        const abort = () => { socket.close(); reject(signal?.reason); };
        const finish = (inUse: boolean | undefined) => { signal?.removeEventListener('abort', abort); resolve(inUse); };
        signal?.addEventListener('abort', abort, { once: true });
        socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code === 'EACCES' || error.code === 'EPERM' ? undefined : error.code === 'EADDRINUSE'));
        socket.listen({ port: binding.hostPort, host: binding.hostAddress, exclusive: true }, () => socket.close(() => finish(false)));
    });
}

/** Docker publications can be enforced by NAT with no listening host process.
 * A denied bind probe is not occupied evidence; native start reports its own
 * typed failure if the observation could not establish a conflict. */
export async function checkCaddyPublishedPortConflicts(bindings: readonly NativeCaddyFirewallExposure[], options: Readonly<{
    docker(args: readonly string[]): Promise<MachineSetupNativeCommandResult>;
    ownedContainerId?: string; signal?: AbortSignal; probeLocalPorts: boolean;
    readLocalListeners?(port?: number): Promise<readonly HostListener[]>;
}>): Promise<Result> {
    for (const publication of await readDockerPublications(options.docker, options.ownedContainerId) ?? []) {
        const binding = bindings.find(binding => binding.protocol === 'tcp' && publication.protocol === 'tcp'
            && binding.hostPort === publication.hostPort && overlaps(binding.hostAddress, publication.hostAddress));
        const name = observedName(publication.containerName);
        if (binding) return conflict(binding.hostPort, name ? `Docker container ${name}` : undefined);
    }
    let listeners: Promise<readonly HostListener[]> | undefined;
    for (const binding of options.probeLocalPorts ? bindings : []) {
        if (binding.protocol !== 'tcp') continue;
        const inUse = await occupied(binding, options.signal);
        const matches = (listener: HostListener) => listener.port === binding.hostPort && overlaps(binding.hostAddress, listener.address);
        if (inUse === undefined && options.readLocalListeners) listeners ??= options.readLocalListeners();
        if (inUse !== true && !(inUse === undefined && (await listeners)?.some(matches))) continue;
        const owners = await options.readLocalListeners?.(binding.hostPort).catch(() => []);
        const names = [...new Set(owners?.filter(matches).flatMap(listener => observedName(listener.name) ?? []))];
        return conflict(binding.hostPort, names.length ? names.join(', ') : undefined);
    }
    return { status: 'ready' };
}
