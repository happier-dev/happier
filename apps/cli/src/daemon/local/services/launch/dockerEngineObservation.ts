import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { request as httpRequest } from 'node:http';
import { createInterface } from 'node:readline';
import { Duplex } from 'node:stream';

import { spawnAuthorizedHostExecLaunchForHost, type HostAuthorizedPluginExecLaunch } from '@/plugins/runtime/invocation/services/exec';
import { computeManagedConnectionBackoffMs, DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import type { MachineServiceNativeRuntimeFactsV1 } from '@happier-dev/protocol/local/services/nativeRuntimeFactsV1';
import { logger } from '@/ui/logger';

type Subscription = Readonly<{ dispose(): Promise<void> }>;
export type DockerEngineEventSource = (request: Readonly<{
    event(value: unknown): void;
    disconnected(): void;
    signal: AbortSignal;
}>) => Promise<Subscription>;

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function openDockerEngineConnection(launch: HostAuthorizedPluginExecLaunch, prefix: readonly string[], signal: AbortSignal) {
    signal.throwIfAborted();
    const process = spawnAuthorizedHostExecLaunchForHost({ command: launch.command,
        args: [...prefix, 'system', 'dial-stdio'], cwd: launch.cwd, env: launch.env,
        // HTTP payloads are consumed by the caller, never command diagnostics.
        maxStdoutBytes: 0, maxStderrBytes: 0, release() {} }, { signal });
    return { process, socket: Duplex.from({ readable: process.child.stdout, writable: process.child.stdin }) };
}

/** Finite, explicitly requested Engine inventory using the same cross-platform
 * transport as events. Docker API v1.51 GET /system/df: repeated type parameters
 * avoid container filesystem measurement. No stream, retry or idle work remains. */
export async function readDockerEngineDiskUsage(launch: HostAuthorizedPluginExecLaunch, prefix: readonly string[], signal: AbortSignal): Promise<unknown> {
    const { process, socket } = openDockerEngineConnection(launch, prefix, signal);
    const request = httpRequest({ method: 'GET', host: 'docker',
        path: '/system/df?type=image&type=volume&type=build-cache', createConnection: () => socket });
    const onAbort = () => request.destroy(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    try {
        const value = await new Promise<unknown>((resolve, reject) => {
            request.once('error', reject);
            void process.handle.waitForExit().then(() => reject(createActionExecuteFailureError({ ok: false, errorCode: 'docker_engine_disconnected', error: 'Docker inventory disconnected' })), reject);
            request.once('response', response => {
                if (response.statusCode !== 200) {
                    response.resume();
                    reject(Object.assign(createActionExecuteFailureError({ ok: false, errorCode: 'docker_engine_http_status', error: 'Docker inventory unavailable' }), { statusCode: response.statusCode }));
                    return;
                }
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer) => chunks.push(chunk));
                response.once('error', reject);
                response.once('aborted', () => reject(createActionExecuteFailureError({ ok: false, errorCode: 'docker_engine_disconnected', error: 'Docker inventory incomplete' })));
                response.once('end', () => {
                    try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
                    catch (error) { reject(error); }
                });
            });
            request.end();
        });
        signal.throwIfAborted();
        return value;
    } finally {
        signal.removeEventListener('abort', onAbort);
        request.destroy();
        socket.destroy();
        await process.dispose();
        await process.waitForSettlement();
    }
}

/** Docker's own transport resolves Unix sockets, named pipes, TLS and contexts.
 * Unlike `docker events`, the HTTP response proves subscription before reconcile.
 * Contract: docker/cli cli/command/system/dial_stdio.go (Docker 29), Engine GET /events.
 */
export function openDockerEngineEvents(launch: HostAuthorizedPluginExecLaunch, prefix: readonly string[]): DockerEngineEventSource {
    return async ({ event, disconnected, signal }) => {
        const { process, socket } = openDockerEngineConnection(launch, prefix, signal);
        let closed = false;
        let disposing: Promise<void> | undefined;
        let lines: ReturnType<typeof createInterface> | undefined;
        const request = httpRequest({ method: 'GET', host: 'docker',
            path: `/events?filters=${encodeURIComponent(JSON.stringify({ type: ['container'] }))}`,
            createConnection: () => socket });
        // A failed dial may close the child before HTTP finishes attaching or
        // after it detaches its socket listeners.
        socket.on('error', error => request.destroy(error));
        const onStreamError = (error: unknown) => {
            if (closed) return;
            closed = true;
            logger.warnLocalFile('[local-service] Docker event stream failed', projectActionFailureCauseV1(error, 'native_compose.events.stream', { allowUnknownErrorCode: false }));
            disconnected();
        };
        const dispose = () => disposing ??= (async () => {
            closed = true;
            lines?.close();
            request.destroy();
            socket.destroy();
            await process.handle.dispose();
        })();
        const onAbort = () => { void dispose().catch(() => {}); };
        signal.addEventListener('abort', onAbort, { once: true });
        try {
            await new Promise<void>((resolve, reject) => {
                request.on('error', reject);
                void process.handle.waitForExit().then(() => reject(new Error('docker_events_disconnected')), reject);
                request.once('response', response => {
                    if (response.statusCode !== 200) { response.resume(); reject(new Error('docker_events_unavailable')); return; }
                    lines = createInterface({ input: response, crlfDelay: Infinity });
                    lines.on('error', onStreamError);
                    lines.on('line', line => {
                        try { event(JSON.parse(line)); }
                        catch (error) {
                            if (!closed) {
                                closed = true;
                                logger.warnLocalFile('[local-service] Docker event parsing failed', projectActionFailureCauseV1(error, 'native_compose.events.parse', { allowUnknownErrorCode: false }));
                                disconnected();
                            }
                        }
                    });
                    response.once('error', onStreamError);
                    response.once('end', () => { if (!closed) disconnected(); });
                    request.off('error', reject);
                    request.on('error', onStreamError);
                    void process.handle.waitForExit().then(() => { if (!closed) disconnected(); }, onStreamError);
                    resolve();
                });
                request.end();
            });
            signal.throwIfAborted();
            return { async dispose() { signal.removeEventListener('abort', onAbort); await dispose(); } };
        } catch (error) {
            signal.removeEventListener('abort', onAbort);
            await dispose();
            throw error;
        }
    };
}

type Registration = Readonly<{
    ids: readonly string[];
    events: DockerEngineEventSource;
    inspectOnExit?: true;
    inspect(ids: readonly string[], signal: AbortSignal): Promise<readonly unknown[] | null>;
    /** Derive the one safe comparison fact before raw Config/HostConfig are discarded. */
    configurationMatches?(container: unknown): boolean | undefined;
    /** Project masked detail facts before raw Config/HostConfig are discarded. */
    configurationDetails?(container: unknown): NonNullable<MachineServiceNativeRuntimeFactsV1['configurationDetails']>[number] | undefined;
    changed(rows: readonly unknown[] | null): void;
    connected?(): void;
}>;

type Engine = ReturnType<typeof createEngine>;
const engines = new Map<string | symbol, Engine>();
const coldEngineConnection = Symbol('cold Docker connection');

/** Existing live/settling observation custody, not configured Docker contexts. */
export function readObservedDockerEngineIds(): readonly string[] {
    return [...engines.keys()].filter((id): id is string => typeof id === 'string');
}

/** One connection, changed-id batch and outage-only recovery owner per actual engine. */
export function observeDockerEngine(engineId: string, registration: Registration) {
    return addEngineRegistration(engineId, registration);
}

/** Wait for the first Engine response when cold discovery has no Engine ID.
 * Reuse the observation owner's reconnect policy. No inventory runs during the outage. */
export async function waitForColdDockerEngineConnection(
    launch: HostAuthorizedPluginExecLaunch, signal: AbortSignal,
): Promise<void> {
    signal.throwIfAborted();
    const connected = Promise.withResolvers<void>();
    const abort = () => connected.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const registration = addEngineRegistration(coldEngineConnection, {
        ids: [], events: openDockerEngineEvents(launch, launch.args),
        async inspect() { return []; }, changed() {}, connected: connected.resolve,
    });
    try { await connected.promise; }
    finally {
        signal.removeEventListener('abort', abort);
        await registration.dispose();
    }
}

function addEngineRegistration(engineId: string | symbol, registration: Registration) {
    let engine = engines.get(engineId);
    if (!engine) {
        engine = createEngine(() => engines.delete(engineId));
        engines.set(engineId, engine);
    }
    return engine.add(registration);
}

function createEngine(retired: () => void) {
    const registrations = new Map<Registration, { ready(): void; value?: string; waiting: Set<() => void> }>();
    const byContainer = new Map<string, Set<Registration>>();
    const pending = new Set<Registration>();
    // Docker emits transition time on health_status events, not in Health.Log probes.
    const healthTransitions = new Map<string, { status: string; since: number }>();
    let stream: Subscription | undefined;
    let streamSource: Registration | undefined;
    let closing = Promise.resolve();
    let connection: AbortController | undefined;
    let connecting: Promise<void> | undefined;
    let connectingSource: Registration | undefined;
    let recovery: ReturnType<typeof setTimeout> | undefined;
    let recoveryAttempt = 0;
    let reconciling: Promise<void> | undefined;
    let inspectingSource: Registration | undefined;
    let scheduled = false;
    let closed = false;
    const publish = (registration: Registration, rows: readonly unknown[] | null) => {
        const retained = registrations.get(registration);
        if (!retained) return;
        const value = JSON.stringify(rows);
        if (value !== retained.value) { retained.value = value; registration.changed(rows); }
        retained.ready();
    };
    const stopRecovery = () => { if (recovery) clearTimeout(recovery); recovery = undefined; };
    const down = () => {
        if (closed) return;
        connection?.abort();
        connection = undefined;
        const previous = stream;
        const previousSource = streamSource;
        stream = undefined;
        if (previous) {
            closing = closing.then(async () => {
                await previous.dispose();
                if (streamSource === previousSource) streamSource = undefined;
            });
            // Reconnect and final disposal still observe this settlement result.
            void closing.catch(() => {});
        }
        pending.clear();
        healthTransitions.clear();
        for (const [registration, retained] of registrations) {
            publish(registration, null);
            for (const resolve of retained.waiting) resolve();
            retained.waiting.clear();
        }
        // Push cannot serve while disconnected: one reconnect on the shared
        // connection-supervisor backoff; a failed attempt re-enters down().
        if (!recovery && registrations.size) {
            recoveryAttempt += 1;
            recovery = setTimeout(() => { recovery = undefined; void connect(); }, computeManagedConnectionBackoffMs({
                attempt: recoveryAttempt,
                minMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs,
                maxMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMaxMs,
                jitterRatio: DEFAULT_MANAGED_CONNECTION_POLICY.jitterRatio,
            }));
            recovery.unref?.();
        }
    };
    const schedule = () => {
        if (scheduled || reconciling || !stream || closed || !pending.size) return;
        scheduled = true;
        queueMicrotask(() => {
            scheduled = false;
            if (!stream || closed || !pending.size) return;
            // A narrow readiness watch must not replace another watch's full snapshot.
            const affected = [...pending];
            pending.clear();
            const ids = [...new Set(affected.flatMap(registration => registration.ids))];
            const current = connection;
            const source = registrations.keys().next().value;
            if (!source || !current) return;
            inspectingSource = source;
            const requested = affected.flatMap(registration => {
                const retained = registrations.get(registration);
                const waiting = [...(retained?.waiting ?? [])];
                retained?.waiting.clear();
                return waiting;
            });
            reconciling = (async () => {
                try {
                    const rows = await source.inspect(ids, current.signal);
                    if (current !== connection || closed) return;
                    if (!rows) { down(); return; }
                    const byId = new Map(rows.flatMap(row => {
                        if (!record(row) || typeof row.Id !== 'string') return [];
                        // Retain only observed service facts, never image env or
                        // unrelated inspect output (which may contain secrets).
                        const config = record(row.Config) ? row.Config : {};
                        const labels = record(config.Labels) ? config.Labels : {};
                        const network = record(row.NetworkSettings) ? row.NetworkSettings : {};
                        const state = record(row.State) ? row.State : {};
                        const host = record(row.HostConfig) ? row.HostConfig : {};
                        const policy = record(host.RestartPolicy) ? host.RestartPolicy : {};
                        const transition = healthTransitions.get(row.Id);
                        return [[row.Id, { native: row, facts: { Id: row.Id,
                            ...(typeof row.Name === 'string' ? { Name: row.Name } : {}),
                            ...(typeof row.Image === 'string' && /^sha256:[a-f0-9]{64}$/u.test(row.Image) ? { Image: row.Image } : {}),
                            Config: { Labels: {
                            'com.docker.compose.project': labels['com.docker.compose.project'],
                            'com.docker.compose.service': labels['com.docker.compose.service'],
                            'com.docker.compose.container-number': labels['com.docker.compose.container-number'],
                            'com.docker.compose.oneoff': labels['com.docker.compose.oneoff'],
                        } }, State: { Status: state.Status, Pid: state.Pid, StartedAt: state.StartedAt, ExitCode: state.ExitCode,
                            ...(record(state.Health) ? { Health: { Status: state.Health.Status,
                                ...(transition && transition.status === state.Health.Status ? { Since: transition.since } : {}) } } : {}) },
                        NetworkSettings: { Ports: network.Ports,
                            ...(record(network.Networks) ? { Networks: Object.fromEntries(Object.keys(network.Networks).map(name => [name, {}])) } : {}) },
                        RestartCount: row.RestartCount,
                        HostConfig: { RestartPolicy: { Name: policy.Name, MaximumRetryCount: policy.MaximumRetryCount },
                            NanoCpus: host.NanoCpus, CpuQuota: host.CpuQuota, CpuPeriod: host.CpuPeriod } } }] as const];
                    }));
                    for (const registration of affected) {
                        publish(registration, registration.ids.flatMap(id => {
                            const observed = byId.get(id);
                            if (!observed) return [];
                            const configurationMatches = registration.configurationMatches?.(observed.native);
                            const configurationDetails = registration.configurationDetails?.(observed.native);
                            return [{ ...observed.facts, ...(configurationMatches === undefined ? {} : { configurationMatches }),
                                ...(configurationDetails === undefined ? {} : { configurationDetails }) }];
                        }));
                    }
                } catch (error) {
                    if (current === connection) {
                        logger.warnLocalFile('[local-service] Docker event inspection failed', projectActionFailureCauseV1(error, 'native_compose.events.inspect', { allowUnknownErrorCode: false }));
                        down();
                    }
                }
            })().finally(() => { for (const resolve of requested) resolve(); inspectingSource = undefined; reconciling = undefined; schedule(); });
        });
    };
    const event = (value: unknown) => {
        if (!record(value) || value.Type !== 'container' || !record(value.Actor) || typeof value.Actor.ID !== 'string'
            || typeof value.Action !== 'string') return;
        // These native events can change health/lifetime/ports. Exec/attach/log
        // traffic is unrelated to service observation and must not cause inspect.
        if (!['start', 'stop', 'die', 'kill', 'restart', 'pause', 'unpause', 'destroy', 'update', 'rename'].includes(value.Action)
            && !value.Action.startsWith('health_status:')) return;
        const affected = byContainer.get(value.Actor.ID);
        if (!affected) return;
        if (value.Action.startsWith('health_status:')) {
            const status = value.Action.slice('health_status:'.length).trim();
            const since = typeof value.timeNano === 'number' ? Math.floor(value.timeNano / 1e6)
                : typeof value.time === 'number' ? value.time * 1000 : NaN;
            if (Number.isSafeInteger(since) && since > 0) healthTransitions.set(value.Actor.ID, { status, since });
            else if (healthTransitions.get(value.Actor.ID)?.status !== status) healthTransitions.delete(value.Actor.ID);
        } else if (['start', 'die', 'restart', 'destroy'].includes(value.Action)) healthTransitions.delete(value.Actor.ID);
        for (const registration of affected) {
            // Liveness watches must see a crash even if the next inspect sees a restart.
            // Completion waits need that inspect to read the exit status.
            if ((value.Action === 'die' && !registration.inspectOnExit) || value.Action === 'restart' || value.Action === 'destroy') {
                publish(registration, null);
            }
            pending.add(registration);
        }
        schedule();
    };
    const connect = () => {
        if (closed || connecting || stream || !registrations.size) return connecting;
        connecting = (async () => {
            try {
                await closing;
                if (closed || !registrations.size) return;
                const source = registrations.keys().next().value;
                if (!source) return;
                connectingSource = source;
                const current = new AbortController();
                connection = current;
                const subscribed = await source.events({ event(value) { if (current === connection) event(value); },
                    disconnected() { if (current === connection) down(); }, signal: current.signal });
                if (current.signal.aborted || closed) { await subscribed.dispose(); return; }
                stream = subscribed;
                streamSource = source;
                stopRecovery();
                recoveryAttempt = 0;
                for (const registration of registrations.keys()) {
                    registration.connected?.();
                    if (registration.ids.length) pending.add(registration);
                }
                schedule();
            } catch (error) {
                if (!closed) {
                    logger.warnLocalFile('[local-service] Docker event connection failed', projectActionFailureCauseV1(error, 'native_compose.events.connect', { allowUnknownErrorCode: false }));
                    down();
                }
            }
        })().finally(() => { connectingSource = undefined; connecting = undefined; });
        return connecting;
    };
    return {
        add(registration: Registration) {
            let ready!: () => void;
            const initial = new Promise<void>(resolve => { ready = resolve; });
            const retained = { ready, waiting: new Set<() => void>() };
            registrations.set(registration, retained);
            if (registration.ids.length) pending.add(registration);
            for (const id of registration.ids) {
                const readers = byContainer.get(id) ?? new Set<Registration>();
                readers.add(registration);
                byContainer.set(id, readers);
            }
            if (closed) void closing.catch(() => publish(registration, null));
            else if (stream) { registration.connected?.(); schedule(); }
            else if (!recovery) void connect();
            else publish(registration, null);
            let disposed = false;
            let disposal: Promise<void> | undefined;
            return { ready: initial, async refresh() {
                if (disposed || !stream || !registration.ids.length) return;
                const refreshed = new Promise<void>(resolve => { retained.waiting.add(resolve); });
                pending.add(registration);
                schedule();
                await refreshed;
            }, dispose() { return disposal ??= (async () => {
                disposed = true;
                registrations.delete(registration);
                pending.delete(registration);
                for (const resolve of retained.waiting) resolve();
                retained.waiting.clear();
                for (const id of registration.ids) {
                    const readers = byContainer.get(id);
                    readers?.delete(registration);
                    if (!readers?.size) { byContainer.delete(id); healthTransitions.delete(id); }
                }
                ready();
                if (registrations.size) {
                    // The selected capture retains its native launch/env custody
                    // until its dispatched native work has physically settled.
                    await Promise.all([inspectingSource === registration ? reconciling : undefined,
                        connectingSource === registration ? connecting : undefined]);
                    if (streamSource === registration) {
                        // A shared stream still borrows its source capture's launch
                        // and environment. Hand over to a surviving registration before
                        // releasing that capture without blanking surviving services to null.
                        connection?.abort();
                        connection = undefined;
                        const previous = stream;
                        const previousSource = streamSource;
                        stream = undefined;
                        if (previous) {
                            closing = closing.then(async () => {
                                await previous.dispose();
                                if (streamSource === previousSource) streamSource = undefined;
                            });
                            void closing.catch(() => {});
                        }
                        try {
                            await Promise.all([closing, reconciling]);
                        } catch (error) {
                            down();
                            throw error;
                        }
                        if (registrations.size) {
                            await connect();
                            await reconciling;
                        }
                    }
                    return;
                }
                if (!closed) {
                    closed = true;
                    connection?.abort();
                    connection = undefined;
                    stopRecovery();
                    const previous = stream;
                    stream = undefined;
                    // Keep this same engine owner in the map until native teardown
                    // settles. An unrelated Project can join while its predecessor
                    // is closing, but cannot open a second engine stream.
                    closing = Promise.all([closing, connecting, previous?.dispose(), reconciling]).then(() => {
                        streamSource = undefined;
                        closed = false;
                        if (registrations.size) void connect();
                        else retired();
                    });
                    void closing.catch(() => {
                        for (const current of registrations.keys()) publish(current, null);
                    });
                }
                await closing;
            })(); } };
        },
    };
}
