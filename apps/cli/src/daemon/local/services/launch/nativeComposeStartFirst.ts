import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { NativeComposeActivatedProject, NativeComposeEnvironmentProject } from './nativeComposeLifecycle';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentServiceCopiesUnavailableV1 } from '@happier-dev/protocol/local/services/nativeRuntimeFactsV1';
import type { MachineNativeEffectContext } from './machineNativeEffectAdmission';

export type NativeComposeRoutingGeneration = Readonly<{
    environmentInstanceId: string;
    engineId: string;
    projectName: string;
    admissionProjectName: string;
    services: readonly Readonly<{
        service: string;
        replicas: readonly Readonly<{ id: string; name: string; networks: readonly string[] }>[];
        stopGracePeriodSeconds: number | undefined;
    }>[];
}>;

/** Every kind except `switched` and `unknown` is a known refusal: with an `incumbent` every route
 * points at it again; without one, routes that moved before the refusal stay on the candidate. */
export type NativeComposeRouteSwitchResult = Readonly<{ kind: 'switched' }>
    | Readonly<{ kind: 'unknown' | 'conflict' | 'unavailable' | 'cancelled'; reason: string;
        details?: unknown; failureCause?: ActionFailureCauseV1 }>;

/** The ingress owner acknowledges its exact route writes. No request counter,
 * wait, retained upstream or second route writer belongs to this native owner. */
export type NativeComposeStartFirstRoutes = Readonly<{
    switch(input: Readonly<{ candidate: NativeComposeRoutingGeneration; incumbent?: NativeComposeRoutingGeneration;
        signal?: AbortSignal }>): Promise<NativeComposeRouteSwitchResult>;
}>;
export type NativeComposeStartFirstInput = Readonly<{
    render: Parameters<NativeComposeEnvironmentProject['activate']>[0]['render'];
    context: MachineNativeEffectContext;
    incumbent: NativeComposeActivatedProject;
    /** Retained generation observed by this deterministic native owner. Omit
     * for the normal candidate start; stable projects require this witness. */
    target?: NativeComposeActivatedProject;
    routes: NativeComposeStartFirstRoutes;
    onPhase?: Parameters<NativeComposeEnvironmentProject['activate']>[0]['onPhase'];
    beforeCommit?: Parameters<NativeComposeEnvironmentProject['activate']>[0]['beforeCommit'];
    signal?: AbortSignal;
}>;
export type NativeComposeStartFirstResult = Readonly<{ kind: 'activated'; activation: NativeComposeActivatedProject }>
    | Readonly<{ kind: 'route_not_switched'; activation: NativeComposeActivatedProject;
        route: Exclude<NativeComposeRouteSwitchResult, { kind: 'switched' }> }>;

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const unavailable = (): never => { throw new PluginError({ code: 'native_failed', message: 'Start-first is unavailable for this native configuration',
    details: { reason: 'deployment_start_first_unavailable' } }); };

export function readNativeComposeEndpointCopiesRefusal(definition: Readonly<Record<string, unknown>>): DeploymentServiceCopiesUnavailableV1 | undefined {
    if (definition.container_name !== undefined) return 'container_name';
    if (definition.network_mode === 'host') return 'host_network';
    if (Array.isArray(definition.ports) && definition.ports.some(port => record(port)
        && port.published !== undefined && port.published !== '' && String(port.published) !== '0')) return 'fixed_host_port';
    return undefined;
}

/** With no image metadata, review can decide only what Compose declares.
 * An empty map means the images are known to have no health check. */
export function assertNativeComposeStartFirstConfiguration(model: Record<string, unknown>,
    imageConfigs: ReadonlyMap<string, Record<string, unknown>> | undefined): void {
    for (const [service, definition] of Object.entries(record(model.services) ? model.services : {})) {
        if (!record(definition)) return unavailable();
        const config = imageConfigs?.get(service)?.config;
        const imageHealth = record(config) && record(config.Healthcheck) ? config.Healthcheck : undefined;
        const health = record(definition.healthcheck) ? definition.healthcheck : undefined;
        const test = health?.test ?? imageHealth?.Test;
        const invalidHealthcheck = test === undefined ? imageConfigs !== undefined
            : !Array.isArray(test) || !test.length || test[0] === 'NONE';
        if (health?.disable === true || invalidHealthcheck
            || readNativeComposeEndpointCopiesRefusal(definition)
            || record(definition.networks) && Object.values(definition.networks).some(network => record(network)
                && (network.ipv4_address !== undefined || network.ipv6_address !== undefined))) return unavailable();
    }
    for (const network of Object.values(record(model.networks) ? model.networks : {})) {
        if (!record(network) || network.external) continue;
        const ipam = record(network.ipam) ? network.ipam : undefined;
        if (Array.isArray(ipam?.config) && ipam.config.some(pool => record(pool)
            && (pool.subnet !== undefined || pool.ip_range !== undefined || pool.gateway !== undefined))) return unavailable();
    }
}

/** Consumes the existing activation/readiness and exact-generation retirement
 * owners. Unknown writes retain both generations for the next admission. */
export async function activateNativeComposeStartFirst(input: NativeComposeStartFirstInput,
    activate: NativeComposeEnvironmentProject['activate']): Promise<NativeComposeStartFirstResult> {
    const signal = input.signal ?? input.context.operation.signal;
    signal?.throwIfAborted();
    const incumbent = input.incumbent.routingGeneration();
    if (incumbent.environmentInstanceId !== input.render.environmentInstanceId
        || incumbent.engineId !== input.render.engineId
        || incumbent.admissionProjectName !== input.render.admissionProjectName
        || incumbent.projectName === input.render.projectName) {
        throw new PluginError({ code: 'native_failed', message: 'Native Compose generation is unavailable',
            details: { reason: 'deployment_generation_unavailable' } });
    }
    const activation = input.target ?? await activate({ render: input.render, context: input.context,
        ...(signal ? { signal } : {}), ...(input.onPhase ? { onPhase: input.onPhase } : {}),
        ...(input.beforeCommit ? { beforeCommit: input.beforeCommit } : {}), cleanupOnFailure: 'retain-images' });
    if (activation.health !== 'healthy') return unavailable();
    const candidate = activation.routingGeneration();
    if (input.target && (candidate.environmentInstanceId !== input.render.environmentInstanceId || candidate.engineId !== input.render.engineId
        || candidate.admissionProjectName !== input.render.admissionProjectName || candidate.projectName !== input.render.projectName)) {
        throw new PluginError({ code: 'native_failed', message: 'Native Compose generation is unavailable',
            details: { reason: 'deployment_generation_unavailable' } });
    }
    signal?.throwIfAborted();
    const route = await input.routes.switch({ candidate, incumbent, ...(signal ? { signal } : {}) });
    signal?.throwIfAborted();
    if (route.kind !== 'switched') return { kind: 'route_not_switched', activation, route };
    // Owner ruling 2026-10-31: Docker consumes each incumbent's StopTimeout.
    // A request exceeding that native grace can be cut; no Happier deadline.
    await input.incumbent.retire({ context: input.context, ...(signal ? { signal } : {}) });
    return { kind: 'activated', activation };
}
