import { homedir } from 'node:os';
import { nativeCaddyContainerMatchesDeclaration, nativeCaddyProfile, readNativeCaddyServiceDeclaration } from '@happier-dev/cli-common/machineSetup';
import type { ManagedServiceNativeObservationV1 } from '@happier-dev/plugin-sdk/managed-services';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import type { InfrastructureServiceDeclaration } from '@/plugins/runtime/invocation/services/infrastructureManagedServices';
import { readNativeComposeEngine } from './nativeComposeEngine';
import { observeDockerEngine, openDockerEngineEvents } from './dockerEngineObservation';
import {
    notifyInstalledInfrastructureDeclarationChanged,
    observeInstalledInfrastructureDeclarationChanges,
} from './installedInfrastructureObservation';

const unknown: ManagedServiceNativeObservationV1 = { phase: 'unknown', readiness: 'not_reported', endpoint: null };
const stopped: ManagedServiceNativeObservationV1 = { phase: 'stopped', readiness: 'not_ready', endpoint: null };
const running: ManagedServiceNativeObservationV1 = { phase: 'running', readiness: 'not_reported', endpoint: null };

/** Wakes on the recipe's settled native install/replace, after its effect. */
export function notifyInstalledCaddyDeclarationChanged(machineId: string): void {
    notifyInstalledInfrastructureDeclarationChanged(machineId);
}

export function observeInstalledCaddyDeclarationChanges(listener: (machineId: string) => void): () => void {
    return observeInstalledInfrastructureDeclarationChanges(listener);
}

/** Inventory and events use the installed daemon's exact Docker profile. This
 * capture reads one positively recipe-owned occurrence and never launches Caddy. */
export async function readInstalledCaddyService(machineId: string, signal: AbortSignal): Promise<
    { status: 'ready'; declaration: InfrastructureServiceDeclaration } | { status: 'absent' | 'unavailable' }> {
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const cwd = homedir();
    const { environmentIo: io } = createProjectNativeIo();
    const command = 'docker';
    const run = (args: readonly string[], nativeSignal: AbortSignal) => io.run({ command, args, cwd, env, signal: nativeSignal });
    const readDeclaration = (nativeSignal: AbortSignal) => readNativeCaddyServiceDeclaration({}, { signal: nativeSignal, run: async request => {
        const result = await run(request.args, nativeSignal);
        return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
    } });
    let captured: Awaited<ReturnType<typeof readDeclaration>>;
    try { captured = await readDeclaration(signal); }
    catch (error) { signal.throwIfAborted(); return { status: 'unavailable' }; }
    if (captured.status === 'needs_setup' || captured.status === 'unavailable' && captured.reason === 'foreign_effect_conflict') {
        return { status: 'absent' };
    }
    if (captured.status !== 'declared' || !/^[a-f0-9]{64}$/u.test(captured.containerId)) return { status: 'unavailable' };
    let engine: Awaited<ReturnType<typeof readNativeComposeEngine>>;
    try { engine = await readNativeComposeEngine({ io, command, prefix: [], cwd, env, signal }); }
    catch { signal.throwIfAborted(); return { status: 'unavailable' }; }
    const { containerId, recipeId } = captured;
    let observation = captured.running ? running : stopped;
    return { status: 'ready', declaration: {
        identity: { kind: 'infrastructure', machineId, serviceId: nativeCaddyProfile.id, declarationRevision: `${recipeId}/${containerId}` },
        name: 'Caddy', signal,
        lifecycle: {
            async inspect() { return observation; },
            async observe(listener, options) {
                const lifetime = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
                lifetime.throwIfAborted();
                const events = openDockerEngineEvents({ command, args: [], cwd, env, release() {} }, []);
                const subscription = observeDockerEngine(engine.id, {
                    ids: [containerId], events,
                    async inspect(ids, nativeSignal) {
                        const result = await run(['inspect', '--type', 'container', ...ids], nativeSignal);
                        const rows: unknown = JSON.parse(result.stdout);
                        return Array.isArray(rows) ? rows : null;
                    },
                    configurationMatches: nativeCaddyContainerMatchesDeclaration,
                    changed(rows) {
                        if (lifetime.aborted) return;
                        const row = rows?.[0];
                        const matches = typeof row === 'object' && row !== null && 'configurationMatches' in row ? row.configurationMatches : undefined;
                        if (rows?.length === 0 || matches === false) notifyInstalledCaddyDeclarationChanged(machineId);
                        const state = typeof row === 'object' && row !== null && 'State' in row ? row.State : undefined;
                        const phase = typeof state === 'object' && state !== null && 'Status' in state ? state.Status : undefined;
                        observation = matches === true ? phase === 'running' ? running
                            : phase === 'exited' || phase === 'dead' || phase === 'created' ? stopped : unknown : unknown;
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
    } };
}
