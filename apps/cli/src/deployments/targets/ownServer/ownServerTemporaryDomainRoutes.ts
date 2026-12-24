import {
    inspectTemporaryRelayAccess,
    openTemporaryRelayAccess,
    type TemporaryRelayAccessHandle,
    type TemporaryRelayAccessRoute,
    type TemporaryRelayAccessStopResult,
    type TemporaryRelayAccessUnavailable,
} from '@happier-dev/cli-common/relayAccess';
import type { DeploymentDomainTemporaryChildRpcV1 } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import type { AccessProviderRefV1 } from '@happier-dev/protocol/plugins/contributions/accessProviderSelection';
import type { EnsureEnvironmentServices } from '@/plugins/runtime/invocation/services/environmentServiceRecovery';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { resolveCloudflaredExecutable } from '@/packagedRuntime/installables/sourceAdapters/cloudflared';
import { readOwnServerTemporaryOriginEndpoint } from './dockerEndpoint';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './paths';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';

type NativeHost = Readonly<{
    acquirePluginRuntimeRegistryLease(): Promise<PluginRuntimeRegistryLease>;
    ensureServiceObservations?: EnsureEnvironmentServices;
    signal?: AbortSignal;
}>;
type OriginSelection = Readonly<{
    serverId: string; environmentId: string; machineId: string;
    provider: AccessProviderRefV1; target: { service: string; containerPort: number };
}>;
type OriginResult =
    | Readonly<{ kind: 'ready'; url: string; signal: AbortSignal; dispose(): void }>
    | Readonly<{ kind: 'unavailable'; reason: 'temporary_domain_origin_unavailable' }>;
type DomainOpen = Readonly<{ kind: 'ready'; handle: TemporaryRelayAccessHandle }> | TemporaryRelayAccessUnavailable
    | Extract<OriginResult, { kind: 'unavailable' }>;
type OpenEndpoint = Pick<TemporaryRelayAccessRoute, 'provider' | 'audience' | 'testOnly' | 'url'>;
type DomainStopped = Readonly<{ kind: 'stopped'; reason: TemporaryRelayAccessStopResult['reason'] | 'connector_not_running' }>;
type DomainRouteFact = Readonly<{
    serverId: string; environmentId: string; domainId: string; accountId: string;
}> & OpenEndpoint;
type Entry = Readonly<{
    serverId: string; environmentId: string; domainId: string; accountId: string;
    opening: Promise<DomainOpen>;
}> & { route?: OpenEndpoint; stopped?: DomainStopped };
export type OwnServerTemporaryDomainResult = Readonly<{ kind: 'ready'; route: OpenEndpoint } | { kind: 'removed' }>
    | DomainStopped | Extract<DomainOpen, { kind: 'unavailable' }>;

const active = new Map<string, Entry>();
const providerContext = { env: process.env, resolveCloudflared: resolveCloudflaredExecutable };

function readEndpoint({ provider, audience, testOnly, url }: TemporaryRelayAccessRoute): OpenEndpoint {
    return { provider, audience, testOnly, url };
}

/** Local readiness belongs to the installed workload. The caller supplies its admitted requester. */
export function listOwnServerTemporaryDomainRoutesForHost(input: Readonly<{ serverId: string; accountId: string }>): readonly DomainRouteFact[] {
    return [...active.values()].flatMap(entry => entry.route && !entry.stopped && entry.serverId === input.serverId
        && entry.accountId === input.accountId ? [{ ...entry.route, serverId: entry.serverId, environmentId: entry.environmentId,
        domainId: entry.domainId, accountId: entry.accountId }] : []);
}

async function readOrigin(host: NativeHost, input: OriginSelection, signal: AbortSignal): Promise<OriginResult> {
    const unavailable = { kind: 'unavailable', reason: 'temporary_domain_origin_unavailable' } as const;
    const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost(input.serverId, input.environmentId);
    const composeService = input.target.service;
    const serviceId = `${environmentInstanceId}/${composeService}`;
    await host.ensureServiceObservations?.({ environmentId: input.environmentId, serviceId, composeService });
    signal.throwIfAborted();
    const lease = await host.acquirePluginRuntimeRegistryLease();
    try {
        const service = lease.registry.projectManagedServices.resolveEnvironmentService(input.serverId, {
            kind: 'deployment', machineId: input.machineId, environmentId: input.environmentId, environmentInstanceId, composeService, serviceId,
        });
        const facts = service?.readNativeRuntimeFacts?.();
        if (!service || facts?.freshness !== 'current' || !facts.configuration) return unavailable;
        const closed = new AbortController();
        const lifetime = AbortSignal.any([closed.signal, service.retirementSignal, ...(host.signal ? [host.signal] : [])]);
        const observation = service.observeHealth(snapshot => {
            if (snapshot.nativePhase === 'stopped') closed.abort();
        });
        let retained = false;
        try {
            const probeSignal = AbortSignal.any([signal, lifetime]);
            if (lifetime.aborted) return unavailable;
            const docker = await service.readNativeDocker?.({ signal: probeSignal });
            if (!docker) return unavailable;
            const endpoint = await readOwnServerTemporaryOriginEndpoint({ docker, ports: facts.configuration.ports,
                containers: service.readNativeContainers?.() ?? [], containerPort: input.target.containerPort,
                platform: process.platform, signal: probeSignal });
            if (endpoint.kind !== 'ready' || lifetime.aborted) return unavailable;
            const literal = endpoint.host === '::1' ? '[::1]' : endpoint.host;
            retained = true;
            return { kind: 'ready', url: `http://${literal}:${endpoint.port}`, signal: lifetime, dispose: () => observation.dispose() };
        } finally {
            if (!retained) observation.dispose();
        }
    } finally {
        await settleDeploymentCleanup('plugin_runtime_registry_lease', () => lease.release(), 'deployment.temporary_domain.cleanup');
    }
}

export async function inspectOwnServerTemporaryDomainForHost(host: NativeHost, input: OriginSelection, signal: AbortSignal) {
    const origin = await readOrigin(host, input, signal);
    if (origin.kind !== 'ready') return origin;
    try {
        return await inspectTemporaryRelayAccess({ provider: input.provider, originUrl: origin.url, ctx: providerContext, signal });
    } finally {
        origin.dispose();
    }
}

async function openRoute(host: NativeHost, input: OriginSelection, signal: AbortSignal): Promise<DomainOpen> {
    const origin = await readOrigin(host, input, signal);
    if (origin.kind !== 'ready') return origin;
    let retained = false;
    try {
        const result = await openTemporaryRelayAccess({ provider: input.provider, origin, ctx: providerContext, signal });
        if (result.kind === 'ready') {
            retained = true;
            void result.handle.settled.then(() => origin.dispose());
        }
        return result;
    } finally {
        if (!retained) origin.dispose();
    }
}

/** Finite Domain Add publishes one route through the selected native provider. */
export async function executeOwnServerTemporaryDomainForHost(host: NativeHost, job: DeploymentDomainTemporaryChildRpcV1,
    signal: AbortSignal): Promise<OwnServerTemporaryDomainResult> {
    const { serverId, environmentId, domainId } = job.input;
    const key = JSON.stringify([serverId, environmentId, domainId]);
    let entry = active.get(key);
    if (job.actionId === 'deployments.domains.remove') {
        if (entry) {
            const opened = await entry.opening;
            if (opened.kind === 'ready') await opened.handle.stop();
            if (active.get(key) === entry) active.delete(key);
        }
        return { kind: 'removed' };
    }
    if (job.origin && !entry) {
        entry = { serverId, environmentId, domainId, accountId: job.providerPlacement.accountId,
            opening: openRoute(host, { ...job.origin, serverId, environmentId, machineId: job.machineId }, signal) };
        active.set(key, entry);
        const selected = entry;
        void selected.opening.then(opened => {
            if (opened.kind !== 'ready') return;
            selected.route = readEndpoint(opened.handle.route);
            return opened.handle.settled.then(({ reason }) => { selected.stopped = { kind: 'stopped', reason }; });
        }, () => {
            if (active.get(key) === selected) active.delete(key);
        });
    }
    if (!entry) return { kind: 'stopped', reason: 'connector_not_running' };
    const opened = await entry.opening;
    if (opened.kind !== 'ready') return { kind: 'unavailable', reason: opened.reason,
        ...('approvalUrl' in opened && opened.approvalUrl ? { approvalUrl: opened.approvalUrl } : {}) };
    return entry.stopped ?? { kind: 'ready', route: readEndpoint(opened.handle.route) };
}
