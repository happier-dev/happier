import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import {
    nativeCaddyProfile,
    nativeCloudflareConnectorContainerMatchesDeclaration,
    nativeCloudflareConnectorProfile,
    readNativeCloudflareConnectorDeclarations,
} from '@happier-dev/cli-common/machineSetup';
import type { ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';
import type { ManagedServiceUnavailableReasonV1 } from '@happier-dev/protocol/local/services/nativeLogsV1';
import { spawnAuthorizedHostExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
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

function systemdUnitObjectPath(unit: string): string {
    const escaped = Buffer.from(unit, 'utf8').reduce((acc, byte) => {
        const isAlphaNum = (byte >= 0x30 && byte <= 0x39)
            || (byte >= 0x41 && byte <= 0x5a)
            || (byte >= 0x61 && byte <= 0x7a);
        return acc + (isAlphaNum ? String.fromCharCode(byte) : `_${byte.toString(16).padStart(2, '0')}`);
    }, '');
    return `/org/freedesktop/systemd1/unit/${escaped}`;
}

async function defaultOpenSystemdUnitMonitor(
    unit: string,
    onEvent: (event: SystemdUnitMonitorEvent) => void,
    signal: AbortSignal,
): Promise<Readonly<{ dispose(): Promise<void> }>> {
    signal.throwIfAborted();
    const match = `type='signal',sender='org.freedesktop.systemd1',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path='${systemdUnitObjectPath(unit)}'`;
    const spawned = spawnAuthorizedHostExecLaunchForHost({
        command: 'busctl',
        args: ['--system', '--json=short', `--match=${match}`, 'monitor'],
        cwd: homedir(),
        env: { ...currentEnv(), LC_ALL: 'C' },
        maxStdoutBytes: 0,
        maxStderrBytes: 4096,
        release() {},
    }, { signal });
    let disposed = false;
    const lines = createInterface({ input: spawned.child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
        if (!disposed && !signal.aborted && line.trim()) onEvent({ kind: 'changed' });
    });
    lines.on('error', error => {
        if (!disposed && !signal.aborted) onEvent({ kind: 'error', error });
    });
    void spawned.handle.waitForExit().then(
        result => {
            if (disposed || signal.aborted) return;
            const exitCode = result.termination.observed.kind === 'exit' ? result.termination.observed.exitCode : null;
            const stderr = new TextDecoder().decode(result.stderr);
            onEvent({ kind: 'closed', exitCode, stderr });
        },
        error => {
            if (!disposed && !signal.aborted) onEvent({ kind: 'error', error });
        },
    );
    return {
        async dispose() {
            if (disposed) return;
            disposed = true;
            lines.close();
            await spawned.handle.dispose();
        },
    };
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
        openSystemdUnitMonitor: defaultOpenSystemdUnitMonitor,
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
 * When systemctl or the system journal refuses access, the state reads `unknown`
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
    const runJournalHeader = (nativeSignal: AbortSignal) => io.run({
        command: 'journalctl',
        args: ['--system', `--unit=${nativeTailscaledProfile.unit}`, '--no-pager', '--header'],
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

        let journalResult: InstalledInfrastructureRunResult;
        try { journalResult = await runJournalHeader(signal); }
        catch (error) {
            signal.throwIfAborted();
            journalResult = isPermissionError(error)
                ? { exitCode: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error), errorCode: 'EACCES' }
                : { exitCode: 1, stdout: '', stderr: '' };
        }
        if (isPermissionDenied(journalResult)) {
            unavailableReason = 'denied';
            observation = unknown;
        }
    }

    const declarationRevision = `${nativeTailscaledProfile.recipeId}/${nativeTailscaledProfile.unit}/${unavailableReason ?? 'accessible'}`;
    const openSystemdUnitMonitor = io.openSystemdUnitMonitor ?? defaultOpenSystemdUnitMonitor;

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
                                observation = unknown;
                                listener(unknown);
                                continue;
                            }
                            const nextProps = parseSystemdProperties(nextResult.stdout);
                            if (nextProps.get('LoadState') === 'not-found') {
                                notifyInstalledInfrastructureDeclarationChanged(machineId);
                                return;
                            }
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
