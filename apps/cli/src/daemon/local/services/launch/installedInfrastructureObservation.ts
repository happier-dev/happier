import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import {
    nativeCaddyProfile,
    nativeCloudflareConnectorContainerMatchesDeclaration,
    nativeCloudflareConnectorProfile,
    readNativeCloudflareConnectorDeclarations,
} from '@happier-dev/cli-common/machineSetup';
import type { ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';
import type { ManagedServiceUnavailableReasonV1 } from '@happier-dev/protocol/local/services/nativeLogsV1';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import type { InfrastructureServiceDeclaration } from '@/plugins/runtime/invocation/services/infrastructureManagedServices';
import { readNativeComposeEngine } from './nativeComposeEngine';
import { observeDockerEngine, openDockerEngineEvents, type DockerEngineEventSource } from './dockerEngineObservation';
import { readInstalledCaddyService } from './installedCaddyObservation';

const unknown: ManagedServiceNativeObservationV1 = { phase: 'unknown', readiness: 'not_reported', endpoint: null };
const stopped: ManagedServiceNativeObservationV1 = { phase: 'stopped', readiness: 'not_ready', endpoint: null };
const running: ManagedServiceNativeObservationV1 = { phase: 'running', readiness: 'not_reported', endpoint: null };

export const nativeTailscaledProfile = {
    id: 'tailscaled',
    revision: 1,
    unit: 'tailscaled.service',
    recipeId: 'tailscale-server@1',
} as const;

export type InstalledInfrastructureRunResult = Readonly<{
    exitCode: number | null;
    stdout: string;
    stderr?: string;
    errorCode?: string;
}>;

export type SystemdUnitMonitorEvent =
    | Readonly<{ kind: 'changed' }>
    | Readonly<{ kind: 'error'; error: unknown }>
    | Readonly<{ kind: 'closed'; exitCode: number | null; stderr?: string }>;

export type InstalledInfrastructureIo = Readonly<{
    platform?: NodeJS.Platform;
    engineId?: string;
    run(request: Readonly<{
        command: string;
        args: readonly string[];
        cwd: string;
        env: Readonly<Record<string, string>>;
        signal: AbortSignal;
    }>): Promise<InstalledInfrastructureRunResult>;
    openDockerEvents?: () => DockerEngineEventSource;
    openSystemdUnitMonitor?: (
        unit: string,
        onEvent: (event: SystemdUnitMonitorEvent) => void,
        signal: AbortSignal,
    ) => Promise<Readonly<{ dispose(): Promise<void> }>>;
}>;

export type InstalledInfrastructureServiceRead =
    | Readonly<{ status: 'ready'; declaration: InfrastructureServiceDeclaration }>
    | Readonly<{ status: 'absent' | 'unavailable' }>;

export type InstalledInfrastructureSourceRead =
    | Readonly<{ sourceId: string; status: 'ready'; declarations: readonly InfrastructureServiceDeclaration[] }>
    | Readonly<{ sourceId: string; status: 'absent' | 'unavailable' }>;

const declarationListeners = new Set<(machineId: string) => void>();

/** Wakes on settled native install/replace/removal of any infrastructure service. */
export function notifyInstalledInfrastructureDeclarationChanged(machineId: string): void {
    for (const listener of declarationListeners) listener(machineId);
}

export function observeInstalledInfrastructureDeclarationChanges(listener: (machineId: string) => void): () => void {
    declarationListeners.add(listener);
    return () => { declarationListeners.delete(listener); };
}

function currentEnv(): Record<string, string> {
    return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function padAlign(offset: number, align: number): number {
    return (align - (offset % align)) % align;
}

function encodeDbusString(value: string): Buffer {
    const bytes = Buffer.from(value, 'utf8');
    const out = Buffer.alloc(4 + bytes.length + 1);
    out.writeUInt32LE(bytes.length, 0);
    bytes.copy(out, 4);
    return out;
}

function encodeDbusHeaderField(code: number, sig: 'o' | 's' | 'g', value: string): Buffer {
    const sigBuf = Buffer.concat([Buffer.from([sig.length]), Buffer.from(sig, 'ascii'), Buffer.from([0])]);
    const valBuf = sig === 'g'
        ? Buffer.concat([Buffer.from([value.length]), Buffer.from(value, 'ascii'), Buffer.from([0])])
        : encodeDbusString(value);
    const align = sig === 'g' ? 1 : 4;
    const pad = padAlign(1 + sigBuf.length, align);
    return Buffer.concat([Buffer.from([code]), sigBuf, Buffer.alloc(pad), valBuf]);
}

function encodeDbusMethodCall(
    serial: number,
    destination: string,
    objectPath: string,
    iface: string,
    member: string,
    stringArg?: string,
): Buffer {
    const body = stringArg !== undefined ? encodeDbusString(stringArg) : Buffer.alloc(0);
    const fields = [
        encodeDbusHeaderField(1, 'o', objectPath),
        encodeDbusHeaderField(2, 's', iface),
        encodeDbusHeaderField(3, 's', member),
        encodeDbusHeaderField(6, 's', destination),
        ...(stringArg !== undefined ? [encodeDbusHeaderField(8, 'g', 's')] : []),
    ];
    const parts: Buffer[] = [];
    let len = 0;
    for (const field of fields) {
        const pad = padAlign(len, 8);
        if (pad) { parts.push(Buffer.alloc(pad)); len += pad; }
        parts.push(field);
        len += field.length;
    }
    const fieldsBuf = Buffer.concat(parts);
    const hdr = Buffer.alloc(16);
    hdr[0] = 0x6c; // little-endian 'l'
    hdr[1] = 1;    // METHOD_CALL
    hdr[2] = 0;    // flags
    hdr[3] = 1;    // protocol version 1
    hdr.writeUInt32LE(body.length, 4);
    hdr.writeUInt32LE(serial, 8);
    hdr.writeUInt32LE(fieldsBuf.length, 12);
    return Buffer.concat([hdr, fieldsBuf, Buffer.alloc(padAlign(16 + fieldsBuf.length, 8)), body]);
}

function parseDbusHeaderFields(msg: Buffer, fieldsLen: number, le: boolean): Readonly<{
    path?: string;
    iface?: string;
    member?: string;
    errorName?: string;
    replySerial?: number;
}> {
    const readU32 = (off: number) => le ? msg.readUInt32LE(off) : msg.readUInt32BE(off);
    const end = 16 + fieldsLen;
    let off = 16;
    let path: string | undefined;
    let iface: string | undefined;
    let member: string | undefined;
    let errorName: string | undefined;
    let replySerial: number | undefined;
    while (off < end) {
        off += padAlign(off - 16, 8);
        if (off + 4 > end) break;
        const code = msg[off++]!;
        const sigLen = msg[off++]!;
        if (off + sigLen + 1 > end) break;
        const sig = msg.subarray(off, off + sigLen).toString('ascii');
        off += sigLen + 1;
        if (sig === 's' || sig === 'o') {
            off += padAlign(off, 4);
            if (off + 4 > end) break;
            const strLen = readU32(off);
            off += 4;
            if (off + strLen + 1 > end) break;
            const val = msg.subarray(off, off + strLen).toString('utf8');
            off += strLen + 1;
            if (code === 1) path = val;
            else if (code === 2) iface = val;
            else if (code === 3) member = val;
            else if (code === 4) errorName = val;
        } else if (sig === 'u') {
            off += padAlign(off, 4);
            if (off + 4 > end) break;
            const val = readU32(off);
            off += 4;
            if (code === 5) replySerial = val;
        } else if (sig === 'g') {
            if (off + 1 > end) break;
            const gLen = msg[off++]!;
            off += gLen + 1;
        } else {
            break;
        }
    }
    return { path, iface, member, errorName, replySerial };
}

function resolveSystemDbusSocketPath(): string {
    const address = process.env.DBUS_SYSTEM_BUS_ADDRESS;
    if (address) {
        const match = /^unix:path=([^,;]+)/u.exec(address.trim());
        if (match?.[1]) return decodeURIComponent(match[1]);
    }
    return '/run/dbus/system_bus_socket';
}

export function systemdUnitObjectPath(unit: string): string {
    const escaped = Buffer.from(unit, 'utf8').reduce((acc, byte) => {
        const isAlphaNum = (byte >= 0x30 && byte <= 0x39)
            || (byte >= 0x41 && byte <= 0x5a)
            || (byte >= 0x61 && byte <= 0x7a);
        return acc + (isAlphaNum ? String.fromCharCode(byte) : `_${byte.toString(16).padStart(2, '0')}`);
    }, '');
    return `/org/freedesktop/systemd1/unit/${escaped}`;
}

/** Upper bound on buffered system D-Bus frames for unit PropertiesChanged/METHOD_RETURN traffic. */
const MAX_DBUS_RECEIVE_BUFFER_BYTES = 1 * 1024 * 1024;

/** Unprivileged systemd unit observer over the system D-Bus Unix socket.
 * Authenticates via AUTH EXTERNAL, calls Hello + AddMatch (unit PropertiesChanged)
 * + org.freedesktop.systemd1.Manager.Subscribe on the same connection so systemd
 * delivers push transitions with zero child processes and zero idle wakeups. */
export async function openSystemdUnitDbusMonitor(
    unit: string,
    onEvent: (event: SystemdUnitMonitorEvent) => void,
    signal: AbortSignal,
    socketPath = resolveSystemDbusSocketPath(),
): Promise<Readonly<{ dispose(): Promise<void> }>> {
    signal.throwIfAborted();
    const unitPath = systemdUnitObjectPath(unit);
    const matchRule = `type='signal',sender='org.freedesktop.systemd1',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path='${unitPath}'`;
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const uidHex = Buffer.from(String(uid), 'ascii').toString('hex');

    return await new Promise((resolveReady, rejectReady) => {
        const socket = createConnection(socketPath);
        let ready = false;
        let disposed = false;
        let authDone = false;
        let buf: Buffer = Buffer.alloc(0);
        const pendingReplies = new Set([1, 2, 3]);

        const cleanup = () => {
            signal.removeEventListener('abort', onAbort);
            socket.removeAllListeners();
            socket.destroy();
        };
        const failReady = (error: Error) => {
            if (ready || disposed) return;
            disposed = true;
            cleanup();
            rejectReady(error);
        };
        const dispose = async () => {
            if (disposed) return;
            disposed = true;
            cleanup();
        };
        const onAbort = () => {
            if (!ready) failReady(new Error('Aborted'));
            else void dispose();
        };
        signal.addEventListener('abort', onAbort, { once: true });

        socket.on('connect', () => {
            if (disposed) return;
            socket.write(`\0AUTH EXTERNAL ${uidHex}\r\n`);
        });
        socket.on('error', error => {
            if (disposed) return;
            if (!ready) failReady(error);
            else {
                disposed = true;
                cleanup();
                onEvent({ kind: 'error', error });
            }
        });
        socket.on('close', () => {
            if (disposed) return;
            if (!ready) failReady(new Error('D-Bus system socket closed before subscribe completed'));
            else {
                disposed = true;
                cleanup();
                onEvent({ kind: 'closed', exitCode: null });
            }
        });
        const closeOverflow = (message: string) => {
            if (disposed) return;
            if (!ready) failReady(new Error(message));
            else {
                disposed = true;
                cleanup();
                onEvent({ kind: 'closed', exitCode: null });
            }
        };
        socket.on('data', chunk => {
            if (disposed) return;
            if (buf.length + chunk.length > MAX_DBUS_RECEIVE_BUFFER_BYTES) {
                closeOverflow('D-Bus receive buffer limit exceeded');
                return;
            }
            buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
            let offset = 0;
            if (!authDone) {
                const eol = buf.indexOf('\r\n');
                if (eol < 0) return;
                const line = buf.subarray(0, eol).toString('utf8');
                offset = eol + 2;
                if (!line.startsWith('OK ')) {
                    const denied = /rejected|denied|auth/iu.test(line);
                    failReady(Object.assign(new Error(`D-Bus auth failed: ${line}`), denied ? { code: 'EACCES' } : {}));
                    return;
                }
                authDone = true;
                socket.write('BEGIN\r\n');
                socket.write(encodeDbusMethodCall(1, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'Hello'));
                socket.write(encodeDbusMethodCall(2, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'AddMatch', matchRule));
                socket.write(encodeDbusMethodCall(3, 'org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager', 'Subscribe'));
            }
            while (!disposed && buf.length - offset >= 16) {
                const le = buf[offset] === 0x6c;
                if (!le && buf[offset] !== 0x42) {
                    closeOverflow('Invalid D-Bus endianness byte');
                    return;
                }
                const bodyLen = le ? buf.readUInt32LE(offset + 4) : buf.readUInt32BE(offset + 4);
                const fieldsLen = le ? buf.readUInt32LE(offset + 12) : buf.readUInt32BE(offset + 12);
                const total = 16 + fieldsLen + padAlign(16 + fieldsLen, 8) + bodyLen;
                if (total > MAX_DBUS_RECEIVE_BUFFER_BYTES) {
                    closeOverflow('D-Bus frame exceeds receive buffer limit');
                    return;
                }
                if (buf.length - offset < total) break;
                const msg = buf.subarray(offset, offset + total);
                offset += total;
                const msgType = msg[1];
                const fields = parseDbusHeaderFields(msg, fieldsLen, le);
                if (!ready && fields.replySerial !== undefined && pendingReplies.has(fields.replySerial)) {
                    if (msgType === 3) {
                        const errName = fields.errorName ?? 'org.freedesktop.DBus.Error.Failed';
                        const denied = /AccessDenied|PermissionDenied|AuthFailed/iu.test(errName);
                        failReady(Object.assign(new Error(`D-Bus call rejected: ${errName}`), denied ? { code: 'EACCES' } : {}));
                        return;
                    }
                    if (msgType === 2) {
                        pendingReplies.delete(fields.replySerial);
                        if (pendingReplies.size === 0) {
                            ready = true;
                            resolveReady({ dispose });
                        }
                    }
                } else if (ready && msgType === 4
                    && fields.iface === 'org.freedesktop.DBus.Properties'
                    && fields.member === 'PropertiesChanged'
                    && fields.path === unitPath) {
                    onEvent({ kind: 'changed' });
                }
            }
            if (!disposed && offset > 0) {
                buf = offset === buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(offset));
            }
        });
    });
}

function defaultIo(): InstalledInfrastructureIo {
    const { environmentIo } = createProjectNativeIo();
    return {
        platform: process.platform,
        run: async request => {
            try {
                const result = await environmentIo.run(request);
                return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
            } catch (error) {
                const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                    ? error.code : undefined;
                if (code === 'ENOENT' || code === 'EACCES' || code === 'EPERM') {
                    return { exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error), errorCode: code };
                }
                throw error;
            }
        },
        openSystemdUnitMonitor: (unit, onEvent, signal) => openSystemdUnitDbusMonitor(unit, onEvent, signal),
    };
}

function isPermissionDenied(result: InstalledInfrastructureRunResult): boolean {
    if (result.errorCode === 'EACCES' || result.errorCode === 'EPERM') return true;
    return /insufficient permissions|permission denied|access denied|interactive authentication required|you are currently not seeing messages from|eacces/iu
        .test(result.stderr ?? '');
}

function isPermissionError(error: unknown): boolean {
    const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'EACCES' || code === 'EPERM') return true;
    const message = error instanceof Error ? error.message : String(error);
    return /insufficient permissions|permission denied|eacces/iu.test(message);
}

function parseSystemdTimestamp(value: string | undefined): number | undefined {
    const timestamp = value ? Date.parse(value) : NaN;
    return Number.isSafeInteger(timestamp) && timestamp > 0 ? timestamp : undefined;
}

function parseSystemdProperties(stdout: string): Map<string, string> {
    return new Map(stdout.split(/\r?\n/u).flatMap(line => {
        const separator = line.indexOf('=');
        return separator < 0 ? [] : [[line.slice(0, separator), line.slice(separator + 1)] as const];
    }));
}

function mapSystemdObservation(properties: Map<string, string>): ManagedServiceNativeObservationV1 {
    const load = properties.get('LoadState');
    const active = properties.get('ActiveState');
    const sub = properties.get('SubState');
    if (load !== 'loaded') return unknown;
    if (active === 'inactive' || active === 'failed') return stopped;
    if (active === 'active' && (sub === 'running' || sub === 'exited')) {
        const healthSince = parseSystemdTimestamp(properties.get('ActiveEnterTimestamp'));
        return healthSince === undefined ? running : { ...running, healthSince };
    }
    return unknown;
}

/** Observes positively recipe-owned cloudflared containers via the same Docker engine
 * event stream as Caddy. Never launches or stops containers. */
export async function readInstalledCloudflaredService(
    machineId: string,
    signal: AbortSignal,
    ioOverride?: InstalledInfrastructureIo,
): Promise<InstalledInfrastructureServiceRead> {
    const env = currentEnv();
    const cwd = homedir();
    const io = ioOverride ?? defaultIo();
    const command = 'docker';
    const run = (args: readonly string[], nativeSignal: AbortSignal) => io.run({ command, args, cwd, env, signal: nativeSignal });
    const readDeclarations = (nativeSignal: AbortSignal) => readNativeCloudflareConnectorDeclarations({
        signal: nativeSignal,
        run: async request => {
            const result = await run(request.args, nativeSignal);
            return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '', ...(result.errorCode ? { errorCode: result.errorCode } : {}) };
        },
    });
    let captured: Awaited<ReturnType<typeof readDeclarations>>;
    try { captured = await readDeclarations(signal); }
    catch { signal.throwIfAborted(); return { status: 'unavailable' }; }
    if (captured.status === 'needs_setup') return { status: 'absent' };
    if (captured.status !== 'declared' || captured.connectors.length === 0) return { status: 'unavailable' };

    const ids = captured.connectors.map(connector => connector.containerId);
    let engineId = io.engineId;
    if (!engineId) {
        try {
            const engine = await readNativeComposeEngine({
                io: createProjectNativeIo().environmentIo,
                command,
                prefix: [],
                cwd,
                env,
                signal,
            });
            engineId = engine.id;
        } catch {
            signal.throwIfAborted();
            return { status: 'unavailable' };
        }
    }
    const { recipeId } = captured;
    let observation: ManagedServiceNativeObservationV1 = captured.connectors.every(connector => connector.running) ? running : stopped;

    return {
        status: 'ready',
        declaration: {
            identity: {
                kind: 'infrastructure',
                machineId,
                serviceId: nativeCloudflareConnectorProfile.id,
                declarationRevision: `${recipeId}/${ids.join(',')}`,
            },
            name: 'Cloudflared',
            signal,
            lifecycle: {
                async inspect() { return observation; },
                async observe(listener, options) {
                    const lifetime = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
                    lifetime.throwIfAborted();
                    const events = io.openDockerEvents?.() ?? openDockerEngineEvents({ command, args: [], cwd, env, release() {} }, []);
                    const subscription = observeDockerEngine(engineId, {
                        ids,
                        events,
                        async inspect(targetIds, nativeSignal) {
                            const result = await run(['inspect', '--type', 'container', ...targetIds], nativeSignal);
                            const rows: unknown = JSON.parse(result.stdout);
                            return Array.isArray(rows) ? rows : null;
                        },
                        configurationMatches: nativeCloudflareConnectorContainerMatchesDeclaration,
                        changed(rows) {
                            if (lifetime.aborted) return;
                            const drift = rows !== null && (rows.length !== ids.length || rows.some(row => {
                                const matches = typeof row === 'object' && row !== null && 'configurationMatches' in row ? row.configurationMatches : undefined;
                                return matches === false;
                            }));
                            if (drift) notifyInstalledInfrastructureDeclarationChanged(machineId);
                            if (rows === null || rows.length !== ids.length) {
                                observation = unknown;
                                listener(observation);
                                return;
                            }
                            let anyStopped = false;
                            let anyUnknown = false;
                            for (const row of rows) {
                                const matches = typeof row === 'object' && row !== null && 'configurationMatches' in row ? row.configurationMatches : undefined;
                                const state = typeof row === 'object' && row !== null && 'State' in row ? row.State : undefined;
                                const phase = typeof state === 'object' && state !== null && 'Status' in state ? state.Status : undefined;
                                if (matches !== true) {
                                    anyUnknown = true;
                                } else if (phase === 'exited' || phase === 'dead' || phase === 'created') {
                                    anyStopped = true;
                                } else if (phase !== 'running') {
                                    anyUnknown = true;
                                }
                            }
                            observation = anyUnknown ? unknown : anyStopped ? stopped : running;
                            listener(observation);
                        },
                    });
                    const abort = () => { void subscription.dispose().catch(() => {}); };
                    lifetime.addEventListener('abort', abort, { once: true });
                    await subscription.ready;
                    lifetime.throwIfAborted();
                    return { async dispose() { lifetime.removeEventListener('abort', abort); await subscription.dispose(); } };
                },
            },
        },
    };
}

/** Observes installed tailscaled.service through the same managed-services owner.
 * Uses unprivileged systemd D-Bus Manager.Subscribe + PropertiesChanged for push
 * updates. When systemctl or systemd D-Bus refuses access, state reads `unknown`
 * with a visible `denied` refusal and is never shown as healthy. */
export async function readInstalledTailscaledService(
    machineId: string,
    signal: AbortSignal,
    ioOverride?: InstalledInfrastructureIo,
): Promise<InstalledInfrastructureServiceRead> {
    const io = ioOverride ?? defaultIo();
    if ((io.platform ?? process.platform) !== 'linux') return { status: 'absent' };
    const env = { ...currentEnv(), LC_ALL: 'C' };
    const cwd = homedir();
    const runUnitShow = (nativeSignal: AbortSignal) => io.run({
        command: 'systemctl',
        args: ['--no-ask-password', 'show', '--no-pager', '--property=LoadState,ActiveState,SubState,ActiveEnterTimestamp', '--', nativeTailscaledProfile.unit],
        cwd,
        env,
        signal: nativeSignal,
    });

    let unitResult: InstalledInfrastructureRunResult;
    try { unitResult = await runUnitShow(signal); }
    catch (error) {
        signal.throwIfAborted();
        if (isPermissionError(error)) {
            unitResult = { exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error), errorCode: 'EACCES' };
        } else {
            return { status: 'unavailable' };
        }
    }

    let unavailableReason: ManagedServiceUnavailableReasonV1 | undefined;
    let observation: ManagedServiceNativeObservationV1 = unknown;

    if (isPermissionDenied(unitResult)) {
        unavailableReason = 'denied';
        observation = unknown;
    } else if (unitResult.errorCode === 'ENOENT') {
        return { status: 'absent' };
    } else if (unitResult.exitCode !== 0) {
        return { status: 'unavailable' };
    } else {
        const properties = parseSystemdProperties(unitResult.stdout);
        if (properties.get('LoadState') === 'not-found') return { status: 'absent' };
        observation = mapSystemdObservation(properties);
    }

    const declarationRevision = `${nativeTailscaledProfile.recipeId}/${nativeTailscaledProfile.unit}/${unavailableReason ?? 'accessible'}`;
    const openSystemdUnitMonitor = io.openSystemdUnitMonitor ?? ((unit, onEvent, nativeSignal) => openSystemdUnitDbusMonitor(unit, onEvent, nativeSignal));

    return {
        status: 'ready',
        declaration: {
            identity: {
                kind: 'infrastructure',
                machineId,
                serviceId: nativeTailscaledProfile.id,
                declarationRevision,
            },
            name: 'Tailscale',
            signal,
            readUnavailableReason: () => unavailableReason,
            lifecycle: {
                async inspect() {
                    return unavailableReason ? unknown : observation;
                },
                async observe(listener, options) {
                    const lifetime = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
                    lifetime.throwIfAborted();
                    if (unavailableReason) {
                        listener(unknown);
                        return { async dispose() {} };
                    }
                    let monitor: Readonly<{ dispose(): Promise<void> }> | undefined;
                    let closed = false;
                    let dirty = false;
                    let refreshing = false;
                    let pending = Promise.resolve();
                    const markUnavailable = (reason: ManagedServiceUnavailableReasonV1) => {
                        if (closed || lifetime.aborted) return;
                        unavailableReason = reason;
                        observation = unknown;
                        listener(unknown);
                    };
                    const refresh = async () => {
                        while (dirty && !closed && !lifetime.aborted) {
                            dirty = false;
                            let nextResult: InstalledInfrastructureRunResult;
                            try { nextResult = await runUnitShow(lifetime); }
                            catch (error) {
                                if (lifetime.aborted || closed) return;
                                markUnavailable(isPermissionError(error) ? 'denied' : 'unavailable');
                                return;
                            }
                            if (lifetime.aborted || closed) return;
                            if (isPermissionDenied(nextResult)) {
                                markUnavailable('denied');
                                return;
                            }
                            if (nextResult.exitCode !== 0) {
                                markUnavailable('unavailable');
                                continue;
                            }
                            const nextProps = parseSystemdProperties(nextResult.stdout);
                            if (nextProps.get('LoadState') === 'not-found') {
                                notifyInstalledInfrastructureDeclarationChanged(machineId);
                                return;
                            }
                            unavailableReason = undefined;
                            observation = mapSystemdObservation(nextProps);
                            listener(observation);
                        }
                    };
                    const schedule = () => {
                        dirty = true;
                        if (refreshing || closed || lifetime.aborted) return;
                        refreshing = true;
                        pending = refresh().finally(() => {
                            refreshing = false;
                            if (dirty && !closed && !lifetime.aborted) schedule();
                        });
                    };
                    const onMonitorEvent = (event: SystemdUnitMonitorEvent) => {
                        if (closed || lifetime.aborted) return;
                        if (event.kind === 'changed') {
                            schedule();
                        } else if (event.kind === 'error') {
                            markUnavailable(isPermissionError(event.error) ? 'denied' : 'unavailable');
                        } else {
                            markUnavailable(isPermissionDenied({ exitCode: event.exitCode, stdout: '', stderr: event.stderr }) ? 'denied' : 'unavailable');
                        }
                    };
                    try {
                        monitor = await openSystemdUnitMonitor(nativeTailscaledProfile.unit, onMonitorEvent, lifetime);
                    } catch (error) {
                        lifetime.throwIfAborted();
                        markUnavailable(isPermissionError(error) ? 'denied' : 'unavailable');
                        return { async dispose() {} };
                    }
                    const dispose = async () => {
                        if (closed) return;
                        closed = true;
                        lifetime.removeEventListener('abort', abort);
                        const active = monitor;
                        monitor = undefined;
                        await active?.dispose().catch(() => {});
                        await pending.catch(() => {});
                    };
                    const abort = () => { void dispose(); };
                    lifetime.addEventListener('abort', abort, { once: true });
                    listener(observation);
                    return { dispose };
                },
            },
        },
    };
}

/** Reads all host-installed infrastructure services independently for reconciliation
 * through the single managed-services owner. */
export async function readInstalledInfrastructureServices(
    machineId: string,
    signal: AbortSignal,
    options?: Readonly<{
        io?: InstalledInfrastructureIo;
        readCaddy?: (machineId: string, signal: AbortSignal) => Promise<InstalledInfrastructureServiceRead>;
    }>,
): Promise<readonly InstalledInfrastructureSourceRead[]> {
    const readCaddy = options?.readCaddy ?? readInstalledCaddyService;
    const [caddy, cloudflared, tailscaled] = await Promise.all([
        readCaddy(machineId, signal),
        readInstalledCloudflaredService(machineId, signal, options?.io),
        readInstalledTailscaledService(machineId, signal, options?.io),
    ]);
    const toSource = (sourceId: string, read: InstalledInfrastructureServiceRead): InstalledInfrastructureSourceRead =>
        read.status === 'ready'
            ? { sourceId, status: 'ready', declarations: [read.declaration] }
            : { sourceId, status: read.status };
    return [
        toSource(nativeCaddyProfile.id, caddy),
        toSource(nativeCloudflareConnectorProfile.id, cloudflared),
        toSource(nativeTailscaledProfile.id, tailscaled),
    ];
}
