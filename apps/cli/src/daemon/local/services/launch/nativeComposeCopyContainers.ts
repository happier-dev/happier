import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isNativeComposeOneOff } from './nativeComposeGeneration';
import { observeDockerEngine, type DockerEngineEventSource } from './dockerEngineObservation';

const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const unavailable = (): never => {
    throw new PluginError({ code: 'native_failed', message: 'Native Compose copy is unavailable',
        details: { reason: 'deployment_generation_unavailable' } });
};
const unhealthy = () => new PluginError({ code: 'native_failed', message: 'Native Compose copy did not become ready',
    details: { reason: 'deployment_activation_failed' } });

type Effect = (args: readonly string[], signal?: AbortSignal) => Promise<Readonly<{ stdout: string }>>;
type Copy = Readonly<{
    id: string;
    number: number;
    state: string;
    restartPolicy?: string;
    name: string;
    networks: readonly string[];
}>;

export function readNativeComposeCopies(rows: readonly Record<string, unknown>[], service: string): readonly Copy[] {
    const copies = rows.flatMap(row => {
        if (!object(row.Config) || !object(row.Config.Labels) || isNativeComposeOneOff(row.Config.Labels)
            || row.Config.Labels['com.docker.compose.service'] !== service) return [];
        const number = Number(row.Config.Labels['com.docker.compose.container-number']);
        if (typeof row.Id !== 'string' || !/^[a-f0-9]{64}$/u.test(row.Id) || !Number.isSafeInteger(number) || number < 1
            || !object(row.State) || typeof row.State.Status !== 'string' || typeof row.Name !== 'string'
            || !object(row.NetworkSettings) || !object(row.NetworkSettings.Networks)) return unavailable();
        const policy = object(row.HostConfig) && object(row.HostConfig.RestartPolicy) ? row.HostConfig.RestartPolicy.Name : undefined;
        return [{ id: row.Id, number, state: row.State.Status, name: row.Name.slice(1),
            networks: Object.keys(row.NetworkSettings.Networks), ...(typeof policy === 'string' ? { restartPolicy: policy } : {}) }];
    });
    if (new Set(copies.map(copy => copy.number)).size !== copies.length) return unavailable();
    return copies.sort((left, right) => left.number - right.number);
}

/** Change only the container policy. Compose retains its declared service and hash. */
export async function reconcileNativeComposeCopyPolicy(copies: readonly Copy[], automatic: boolean, declared: string | undefined,
    run: Effect, signal?: AbortSignal): Promise<void> {
    if (!automatic && declared !== 'always') return;
    const ids = copies.filter(copy => copy.restartPolicy === (automatic ? 'always' : 'unless-stopped')).map(copy => copy.id);
    if (ids.length) await run(['update', automatic ? '--restart=unless-stopped' : '--restart=always', ...ids], signal);
}

type Readiness = 'started' | 'healthy' | 'running_or_healthy' | 'completed';

/** Exact-ID readiness uses the shared native event/inspect owner. Stopped spares
 * never participate in a wait. A failed or disconnected native wait settles. */
export async function awaitNativeComposeCopies(input: Readonly<{
    ids: readonly string[];
    engineId: string;
    events: DockerEngineEventSource;
    run: Effect;
    readiness: Readiness;
    signal?: AbortSignal;
}>): Promise<void> {
    if (!input.ids.length) return;
    input.signal?.throwIfAborted();
    const ready = Promise.withResolvers<void>();
    const onAbort = () => ready.reject(input.signal?.reason);
    const registration = observeDockerEngine(input.engineId, {
        ids: input.ids,
        events: input.events,
        ...(input.readiness === 'completed' ? { inspectOnExit: true } : {}),
        async inspect(ids, signal) {
            const rows: unknown = JSON.parse((await input.run(['inspect', '--type', 'container', ...ids], signal)).stdout);
            return Array.isArray(rows) ? rows : null;
        },
        changed(rows) {
            if (!rows || rows.length !== input.ids.length) { ready.reject(unhealthy()); return; }
            let pending = false;
            for (const row of rows) {
                if (!object(row) || !object(row.State)) { ready.reject(unhealthy()); return; }
                const state = row.State;
                if (input.readiness === 'completed') {
                    if (state.Status === 'running') pending = true;
                    else if (state.Status !== 'exited' || state.ExitCode !== 0) { ready.reject(unhealthy()); return; }
                    continue;
                }
                if (state.Status !== 'running') { ready.reject(unhealthy()); return; }
                if (input.readiness === 'started') continue;
                if (!object(state.Health)) {
                    if (input.readiness === 'healthy') { ready.reject(unhealthy()); return; }
                } else if (state.Health.Status === 'starting') pending = true;
                else if (state.Health.Status !== 'healthy') { ready.reject(unhealthy()); return; }
            }
            if (!pending) ready.resolve();
        },
    });
    input.signal?.addEventListener('abort', onAbort, { once: true });
    if (input.signal?.aborted) onAbort();
    try { await ready.promise; }
    finally {
        input.signal?.removeEventListener('abort', onAbort);
        await registration.dispose();
    }
}

export async function startNativeComposeProjectCopies(input: Readonly<{
    services: readonly string[];
    model: Record<string, unknown>;
    healthServices: readonly string[];
    completed: ReadonlySet<string>;
    ids(service: string): readonly Copy[];
    wanted: ReadonlyMap<string, number>;
    start(ids: readonly string[]): Promise<void>;
    wait(ids: readonly string[], readiness: Readiness): Promise<void>;
}>): Promise<void> {
    const started = new Map<string, Promise<readonly string[]>>();
    const definitions = object(input.model.services) ? input.model.services : {};
    const requested = new Set(input.services);
    const start = (service: string, ancestors: readonly string[]): Promise<readonly string[]> => {
        if (ancestors.includes(service)) return Promise.reject(unhealthy());
        const existing = started.get(service);
        if (existing) return existing;
        const definition = definitions[service];
        const dependencies = object(definition) && object(definition.depends_on) ? definition.depends_on : {};
        const result = (async () => {
            for (const [dependency, condition] of Object.entries(dependencies)) {
                if (!requested.has(dependency)) continue;
                try {
                    const ids = await start(dependency, [...ancestors, service]);
                    const requirement = object(condition) ? condition.condition : undefined;
                    if (requirement === 'service_healthy') await input.wait(ids, 'healthy');
                    if (requirement === 'service_completed_successfully') await input.wait(ids, 'completed');
                } catch (error) {
                    if (!object(condition) || condition.required !== false) throw error;
                }
            }
            const copies = input.ids(service).slice(0, input.wanted.get(service));
            const ids = copies.map(copy => copy.id);
            const stopped = copies.filter(copy => copy.state !== 'running').map(copy => copy.id);
            if (stopped.length) await input.start(stopped);
            return ids;
        })();
        started.set(service, result);
        return result;
    };
    for (const service of input.services) await start(service, []);
    for (const service of input.healthServices) {
        await input.wait(await start(service, []), input.completed.has(service) ? 'completed' : 'running_or_healthy');
    }
}
