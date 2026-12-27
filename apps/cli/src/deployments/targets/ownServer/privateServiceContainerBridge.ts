import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { BlockList, connect, createServer, isIP, isIPv4, type Socket } from 'node:net';
import { platform } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { projectActionFailureCauseV1, type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { NativeDockerEngineFacts } from '@happier-dev/cli-common/machineSetup';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { readOwnServerDockerEndpoint } from './dockerEndpoint';

type UnavailableReason = 'docker_desktop_unsupported' | 'host_platform_unsupported' | 'remote_docker_unsupported'
    | 'docker_endpoint_unobservable' | 'docker_network_inspect_failed' | 'docker_network_inspection_invalid'
    | 'docker_network_driver_unsupported' | 'listener_bind_failed' | 'relay_image_pull_failed' | 'relay_container_failed';

type UnavailablePhase = 'platform' | 'network_inspect' | 'listener' | 'relay';

export class PrivateServiceContainerBridgeUnavailableError extends Error implements ActionExecuteFailure {
    readonly code = 'private_service_container_bridge_unavailable';
    readonly ok = false;
    readonly errorCode = this.code;
    readonly error = this.code;
    readonly details: Readonly<{ reason: UnavailableReason; phase: UnavailablePhase }>;
    readonly failureCause: ActionFailureCauseV1;

    constructor(readonly reason: UnavailableReason, readonly phase: UnavailablePhase, options?: ErrorOptions) {
        super(reason, options);
        this.details = { reason, phase };
        const bridgePhase = `deployment.reference.${phase}`;
        const nativeCause = projectActionFailureCauseV1(options?.cause, bridgePhase);
        this.failureCause = nativeCause.phase === bridgePhase && nativeCause.errorCode === null && nativeCause.httpStatus === null
            ? { phase: bridgePhase, errorClass: 'Error', errorCode: reason, httpStatus: null }
            : nativeCause;
    }
}

export type PrivateServiceContainerBridge = Readonly<{
    host: string;
    port: number;
    networkId: string;
    networkName: string;
    ensureRunning(docker: ProjectNativeDockerPort, signal?: AbortSignal): Promise<PrivateServiceContainerBridge>;
    close(): Promise<void>;
}>;

// Docker Official HAProxy 3.2 Alpine, OCI index for the selected engine platform.
const relayImage = 'docker.io/library/haproxy@sha256:1c3568e520453cc8ba98c39501febcf450429c80e6cc27ecad779961d76e597c';
const relayPort = 8080;
const relayPrefix = 'happier-relay-';
const relayName = /^happier-relay-[a-f0-9]{32}$/u;
const directoryLabel = 'dev.happier.private-relay.directory';
// Linux bounds Unix socket paths. The inherited TMPDIR can exceed that bound.
const relaySocketRoot = '/tmp';
const socketFile = 'forward.sock';
const relayConfigFile = 'haproxy.cfg';
const httpOriginDirective = '    http-request set-header Host ';
const mountTarget = '/happier-relay';
const networkInspection = z.array(z.object({
    Id: z.string().min(1), Name: z.string().min(1), Driver: z.string(), Scope: z.string(),
    IPAM: z.object({ Config: z.array(z.object({ Subnet: z.string(), Gateway: z.string().optional() })) }),
})).length(1);

export function resolvePrivateServiceContainerRelayHost(input: Readonly<{
    uid: number; engineId: string; networkId: string; key: string;
}>): string {
    return relayPrefix + createHash('sha256').update(JSON.stringify([
        input.uid, input.engineId, input.networkId, input.key,
    ])).digest('hex').slice(0, 32);
}

export function readPrivateServiceContainerRelayHost(address: Readonly<{ host: string; port: number }>): string | null {
    return address.port === relayPort && relayName.test(address.host) ? address.host : null;
}

/** Remove orphaned `happier-relay-*` containers left on an Environment's Compose networks after a daemon restart. */
export async function removeOrphanedPrivateServiceRelaysForProjects(input: Readonly<{
    projects: readonly string[];
    run: (args: readonly string[]) => Promise<Readonly<{ exitCode: number | null; stdout: string; stderr: string }>>;
}>): Promise<void> {
    const networkIds = new Set<string>();
    const projectSet = new Set(input.projects);
    const listed = projectSet.size
        ? await input.run(['network', 'ls', '--no-trunc', '--filter', 'label=com.docker.compose.project',
            '--format', '{{.ID}}\t{{.Label "com.docker.compose.project"}}']).catch(() => null)
        : null;
    if (listed && listed.exitCode === 0) {
        for (const row of listed.stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)) {
            const [id, project] = row.split('\t');
            if (id && project && projectSet.has(project)) networkIds.add(id);
        }
    }
    const containerLists = await Promise.all([...networkIds].map(networkId =>
        input.run(['container', 'ls', '--all', '--no-trunc', '--filter', `network=${networkId}`,
            '--filter', `label=${directoryLabel}`, '--format', `{{.ID}}\t{{.Names}}\t{{.Label "${directoryLabel}"}}`]).catch(() => null)));
    const removedIds = new Set<string>();
    const directoriesToRemove: string[] = [];
    for (const listed of containerLists) {
        if (!listed || listed.exitCode !== 0) continue;
        for (const line of listed.stdout.split(/\r?\n/u).map(row => row.trim()).filter(Boolean)) {
            const [id, rawName, ...rest] = line.split('\t');
            const name = rawName?.replace(/^\/+/u, '') ?? '';
            const oldDirectory = rest.join('\t').trim();
            if (!id || !/^[a-f0-9]{64}$/u.test(id) || !relayName.test(name) || removedIds.has(id)) continue;
            removedIds.add(id);
            const oldName = basename(oldDirectory);
            if (oldDirectory && dirname(oldDirectory) === relaySocketRoot
                && oldName.startsWith(`${name}-`) && /^[a-zA-Z0-9]{6}$/u.test(oldName.slice(name.length + 1))) {
                directoriesToRemove.push(oldDirectory);
            }
        }
    }
    if (removedIds.size > 0) {
        await input.run(['container', 'rm', '--force', ...removedIds]).catch(() => null);
    }
    if (directoriesToRemove.length > 0) {
        await Promise.all(directoriesToRemove.map(oldDirectory =>
            rm(oldDirectory, { recursive: true, force: true }).catch(() => undefined)));
    }
}

/** The container owns the TCP listener and enforces the admitted subnet. The
 * host only serves its forward through the relay's private bind mount. */
export async function acquirePrivateServiceContainerBridge(input: Readonly<{
    docker: ProjectNativeDockerPort;
    engine: NativeDockerEngineFacts;
    networkId: string;
    route: Readonly<{ key: string }> | Readonly<{ restoredHost: string }>;
    signal?: AbortSignal;
}> & (
    | Readonly<{ forward: Readonly<{ host: string; port: number }>; preserveHttpOrigin?: true; isRetained?: () => boolean }>
    | Readonly<{ restoreHttpOrigin: true }>
)): Promise<PrivateServiceContainerBridge> {
    input.signal?.throwIfAborted();
    if (input.engine.kind === 'dockerDesktop') throw new PrivateServiceContainerBridgeUnavailableError('docker_desktop_unsupported', 'platform');
    if (platform() !== 'linux') throw new PrivateServiceContainerBridgeUnavailableError('host_platform_unsupported', 'platform');
    let endpoint: string | null;
    try {
        const observed = await readOwnServerDockerEndpoint(input.docker, input.signal);
        if ('parseError' in observed) throw observed.parseError;
        endpoint = observed.host;
    } catch (cause) {
        input.signal?.throwIfAborted();
        throw new PrivateServiceContainerBridgeUnavailableError('docker_endpoint_unobservable', 'platform', { cause });
    }
    input.signal?.throwIfAborted();
    if (!endpoint) throw new PrivateServiceContainerBridgeUnavailableError('docker_endpoint_unobservable', 'platform');
    if (!endpoint.startsWith('unix://')) throw new PrivateServiceContainerBridgeUnavailableError('remote_docker_unsupported', 'platform');

    const run = async (args: readonly string[], reason: UnavailableReason, phase: 'network_inspect' | 'relay',
        signal = input.signal, docker = input.docker) => {
        try {
            signal?.throwIfAborted();
            const result = await docker.run(args, signal);
            if (result.exitCode !== 0 || result.stdoutTruncated) throw Object.assign(new Error('Docker operation failed'), { exitCode: result.exitCode });
            return result.stdout.trim();
        } catch (cause) {
            signal?.throwIfAborted();
            throw new PrivateServiceContainerBridgeUnavailableError(reason, phase, { cause });
        }
    };
    const inspected = await run(['network', 'inspect', input.networkId], 'docker_network_inspect_failed', 'network_inspect');
    let network: z.infer<typeof networkInspection>[number];
    try { network = networkInspection.parse(JSON.parse(inspected))[0]!; }
    catch (cause) { throw new PrivateServiceContainerBridgeUnavailableError('docker_network_inspection_invalid', 'network_inspect', { cause }); }
    if (network.Driver !== 'bridge' || network.Scope !== 'local') {
        throw new PrivateServiceContainerBridgeUnavailableError('docker_network_driver_unsupported', 'network_inspect');
    }
    // Preserve IPv4 reach and derive the ACL from native IPAM. Parse before
    // projecting these values into the relay's configuration language.
    const ipv4 = network.IPAM.Config.find(({ Subnet }) => !Subnet.includes(':'));
    const subnet = ipv4?.Subnet ?? '';
    const gateway = ipv4?.Gateway ?? '';
    try {
        const [address, prefix, extra] = subnet.split('/');
        if (!address || !isIPv4(address) || prefix === undefined || !/^\d+$/u.test(prefix) || extra !== undefined || !isIPv4(gateway)) {
            throw new Error('Invalid IPv4 subnet or gateway');
        }
        const range = new BlockList();
        range.addSubnet(address, Number(prefix), 'ipv4');
        if (!range.check(gateway, 'ipv4')) throw new Error('Gateway outside the IPv4 subnet');
    } catch (cause) { throw new PrivateServiceContainerBridgeUnavailableError('docker_network_inspection_invalid', 'network_inspect', { cause }); }

    const uid = process.getuid!();
    const gid = process.getgid!();
    const host = 'restoredHost' in input.route ? input.route.restoredHost
        : resolvePrivateServiceContainerRelayHost({ uid, engineId: input.engine.id, networkId: network.Id, key: input.route.key });
    if (!relayName.test(host)) throw new PrivateServiceContainerBridgeUnavailableError('relay_container_failed', 'relay');
    // List by both name and ownership label. Docker refuses a conflicting name
    // held by a foreign container. Cleanup always targets the observed immutable ID.
    const orphan = await run(['container', 'ls', '--all', '--no-trunc', '--filter', `name=^/${host}$`,
        '--filter', `label=${directoryLabel}`, '--format', `{{.ID}} {{.Label "${directoryLabel}"}}`], 'relay_container_failed', 'relay');
    const [orphanId = '', ...paths] = orphan.split(' ');
    const oldDirectory = paths.join(' ');
    const oldName = basename(oldDirectory);
    const ownedDirectory = dirname(oldDirectory) === relaySocketRoot && oldName.startsWith(`${host}-`)
        && /^[a-zA-Z0-9]{6}$/u.test(oldName.slice(host.length + 1));
    if (orphan && !/^[a-f0-9]{64}$/u.test(orphanId))
        throw new PrivateServiceContainerBridgeUnavailableError('relay_container_failed', 'relay');

    let forward: Readonly<{ host: string; port: number }>;
    let preserveHttpOrigin: true | undefined;
    const restoreHttpOrigin = 'restoreHttpOrigin' in input;
    const isRetained = restoreHttpOrigin ? () => true : input.isRetained;
    if (restoreHttpOrigin) {
        // This alias already belongs to a retained exporter. Carry the exact origin
        // its bridge used, even if the Environment now selects another collector.
        try {
            if (!orphanId || !ownedDirectory) throw new Error('Retained relay directory is unavailable');
            const directory = await lstat(oldDirectory);
            if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) !== 0)
                throw new Error('Retained relay directory is unavailable');
            const config = await readFile(join(oldDirectory, relayConfigFile), 'utf8');
            const authority = config.split('\n').find(line => line.startsWith(httpOriginDirective))?.slice(httpOriginDirective.length);
            const match = /^(\[[^\]\s]+\]|[^\s:]+):([0-9]+)$/u.exec(authority ?? '');
            if (!match) throw new Error('Retained relay HTTP origin is unavailable');
            forward = { host: match[1]!.replace(/^\[(.*)\]$/u, '$1'), port: Number(match[2]) };
            preserveHttpOrigin = true;
        } catch (cause) {
            input.signal?.throwIfAborted();
            throw new PrivateServiceContainerBridgeUnavailableError('relay_container_failed', 'relay', { cause });
        }
    } else {
        forward = input.forward;
        preserveHttpOrigin = input.preserveHttpOrigin;
    }
    let httpAuthority: string | undefined;
    if (preserveHttpOrigin) {
        const { host: originHost, port } = forward;
        const family = isIP(originHost);
        if (!family || !Number.isInteger(port) || port < 1 || port > 65535)
            throw new PrivateServiceContainerBridgeUnavailableError('relay_container_failed', 'relay');
        httpAuthority = `${family === 6 ? `[${originHost}]` : originHost}:${port}`;
    }
    if (!restoreHttpOrigin) {
        if (orphanId) {
            await run(['container', 'rm', '--force', orphanId], 'relay_container_failed', 'relay');
            if (ownedDirectory) await rm(oldDirectory, { recursive: true, force: true });
        }
        const present = await input.docker.run(['image', 'inspect', '--format', '{{.Id}}', relayImage], input.signal).catch(() => null);
        if (present?.exitCode !== 0) await run(['image', 'pull', relayImage], 'relay_image_pull_failed', 'relay');
    }
    input.signal?.throwIfAborted();

    let directory: string | undefined;
    let containerId: string | undefined;
    const server = createServer({ allowHalfOpen: true, pauseOnConnect: true });
    const sockets = new Set<Socket>();
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => closing ??= (async () => {
        input.signal?.removeEventListener('abort', onAbort);
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve, reject) => server.close(error => {
            if (error && 'code' in error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
            else resolve();
        }));
        // A retained exporter survives daemon shutdown with this exact bridge configuration.
        if (input.signal?.aborted && containerId && preserveHttpOrigin && isRetained?.()) return;
        // The caller's signal has often already ended when custody retires.
        // A failed removal leaves an owned orphan for the next acquisition.
        if (containerId) {
            if (input.docker.removeOwnedContainer) {
                try {
                    const removed = await input.docker.removeOwnedContainer(containerId);
                    if (removed.exitCode !== 0) throw new Error('Docker container removal failed');
                } catch (cause) { throw new PrivateServiceContainerBridgeUnavailableError('relay_container_failed', 'relay', { cause }); }
            } else {
                await run(['container', 'rm', '--force', containerId], 'relay_container_failed', 'relay', new AbortController().signal);
            }
        }
        if (directory) await rm(directory, { recursive: true, force: true });
    })();
    const onAbort = () => { void close().catch(() => undefined); };
    server.on('connection', client => {
        if (closing) { client.destroy(); return; }
        const target = connect({ host: forward.host, port: forward.port, allowHalfOpen: true });
        sockets.add(client); sockets.add(target);
        const release = () => { client.destroy(); target.destroy(); };
        client.once('error', release); target.once('error', release);
        // After a graceful EOF, pipe has ended the peer's writable side.
        // Let it flush pending bytes before closing the other socket.
        client.once('close', () => {
            sockets.delete(client);
            if (!client.readableEnded) target.destroy();
        });
        target.once('close', () => {
            sockets.delete(target);
            if (!target.readableEnded) client.destroy();
        });
        target.once('connect', () => {
            // Native streams own backpressure and independent EOF propagation.
            client.pipe(target); target.pipe(client); client.resume();
        });
    });
    let phase: 'listener' | 'relay' = 'listener';
    try {
        const relayDirectory = restoreHttpOrigin ? oldDirectory : await mkdtemp(join(relaySocketRoot, `${host}-`));
        const socketPath = join(relayDirectory, socketFile);
        if (restoreHttpOrigin) {
            // Keep the installed transport and its origin through a failed recovery.
            await rm(socketPath, { force: true });
        } else {
            directory = relayDirectory;
            const config = [
                'defaults', httpAuthority ? '    mode http' : '    mode tcp', '    retries 0',
                'listen forward', `    bind 0.0.0.0:${relayPort}`,
                `    acl consumer_subnet src ${subnet}`,
                // Docker can masquerade traffic from another bridge as this gateway.
                `    acl bridge_gateway src ${gateway}`,
                '    tcp-request connection reject unless consumer_subnet !bridge_gateway',
                ...(httpAuthority ? [`${httpOriginDirective}${httpAuthority}`] : []),
                `    server forward unix@${mountTarget}/${socketFile}`, '',
            ].join('\n');
            await writeFile(join(relayDirectory, relayConfigFile), config, { mode: 0o600 });
        }
        const listening = once(server, 'listening', { signal: input.signal });
        server.listen(socketPath);
        await listening;
        phase = 'relay';
        if (restoreHttpOrigin) {
            await run(['container', 'start', orphanId], 'relay_container_failed', 'relay');
            containerId = orphanId;
            directory = relayDirectory;
        } else {
            const source = `src=${directory}`;
            const mount = /[,"]/u.test(source) ? `"${source.replaceAll('"', '""')}"` : source;
            containerId = await run(['container', 'create', '--pull', 'never', '--name', host,
                '--label', `${directoryLabel}=${directory}`, '--restart', 'unless-stopped',
                '--user', `${uid}:${gid}`, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
                '--network', network.Id, '--network-alias', host, '--mount', `type=bind,${mount},dst=${mountTarget},readonly`,
                relayImage, 'haproxy', '-f', `${mountTarget}/${relayConfigFile}`], 'relay_container_failed', 'relay');
            if (!/^[a-f0-9]{64}$/u.test(containerId)) {
                containerId = undefined;
                throw new PrivateServiceContainerBridgeUnavailableError('relay_container_failed', 'relay');
            }
            await run(['container', 'start', containerId], 'relay_container_failed', 'relay');
        }
        input.signal?.throwIfAborted();
        server.on('error', onAbort);
        input.signal?.addEventListener('abort', onAbort, { once: true });
        const id = containerId;
        const bridge: PrivateServiceContainerBridge = { host, port: relayPort, networkId: network.Id, networkName: network.Name, close,
            async ensureRunning(docker, signal) {
                const state = await run(['container', 'ls', '--all', '--no-trunc', '--filter', `id=${id}`, '--format', '{{.State}}'],
                    'relay_container_failed', 'relay', signal, docker);
                if (!state) {
                    // This exact container is gone. Retire only its Unix listener
                    // and let the existing owner acquire the same alias again.
                    containerId = undefined;
                    await close();
                    signal?.throwIfAborted();
                    return acquirePrivateServiceContainerBridge({ docker, engine: input.engine, networkId: network.Id, route: input.route,
                        signal: input.signal, forward, preserveHttpOrigin, isRetained });
                }
                if (state !== 'running') await run(['container', 'start', id], 'relay_container_failed', 'relay', signal, docker);
                return bridge;
            } };
        return bridge;
    } catch (cause) {
        await close().catch(() => undefined);
        input.signal?.throwIfAborted();
        if (cause instanceof PrivateServiceContainerBridgeUnavailableError) throw cause;
        throw new PrivateServiceContainerBridgeUnavailableError(phase === 'listener' ? 'listener_bind_failed' : 'relay_container_failed', phase, { cause });
    }
}
