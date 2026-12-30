import type { DockerPublication } from '@happier-dev/cli-common/machineSetup';
import { readDeploymentEnvironmentIdFromSourcePathForHost } from './paths';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import type { MachinePrivateNetworkObservationV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { MachineFirewallTransitionIntentV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { NativeComposeRuntimeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { isLiteralLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { DeploymentServiceExportV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';

const unavailable = (): never => {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'private_scope_unenforceable', error: 'private_scope_unenforceable' });
};

type ServicePublications = Pick<Parameters<typeof privateServicePublicationBindings>[0], 'exports' | 'services'>;

function readServicePublication(
    ports: NativeComposeRuntimeReview['services'][number]['ports'],
    exported: ServicePublications['exports'][number],
    loopback = false,
) {
    const matching = ports.filter(port => port.protocol === 'tcp' && Number(port.target) === exported.containerPort);
    const dual = exported.exposure === 'privateNetwork' && exported.transport?.kind === 'iroh';
    const selected = dual ? matching.filter(port => Boolean(port.bindAddress && isLiteralLoopbackHostname(port.bindAddress)) === loopback) : matching;
    if (matching.length !== (dual ? 2 : 1) || selected.length !== 1) return unavailable();
    const port = selected[0]!;
    const hostPort = Number(port.published);
    return { port, hostPort };
}

export function assertIrohServiceNetworkMode(exported: ServicePublications['exports'][number],
    risks: NativeComposeRuntimeReview['risks']): void {
    if (exported.transport?.kind === 'iroh'
        && risks.some(risk => risk.kind === 'host_network' && risk.service === exported.service)) unavailable();
}

/** Iroh reaches an actual loopback publication and never installs a network permit. */
export function selectAppliedServicePublications(input: ServicePublications & Pick<NativeComposeRuntimeReview, 'inspection' | 'risks'>
    & Readonly<{ allowAbsentLoopback?: boolean }>): ServicePublications['exports'] {
    return input.exports.filter(exported => {
        if (exported.transport?.kind !== 'iroh') return true;
        assertIrohServiceNetworkMode(exported, input.risks);
        const ports = input.services.find(service => service.name === exported.service)?.ports ?? [];
        // A selected release can predate an Iroh share. Skip it only when the
        // rendered configuration proves there is no corresponding bind.
        if (input.allowAbsentLoopback && exported.exposure === 'loopback' && input.inspection === 'complete'
            && ports.every(port => Number.isInteger(Number(port.target)) && port.target !== null && port.protocol !== null
                && (port.protocol !== 'tcp' || Number(port.target) !== exported.containerPort))) return false;
        const { port, hostPort } = readServicePublication(ports, exported, true);
        // Omitted or zero asks Docker for an ephemeral port; inspection supplies
        // the positive assigned port before any connection can resolve.
        if (port.published !== null && port.published !== 0 && port.published !== '0'
            && !DeploymentServiceExportV1Schema.shape.containerPort.safeParse(hostPort).success) return unavailable();
        if (!port.bindAddress || !isLiteralLoopbackHostname(port.bindAddress)) return unavailable();
        return true;
    });
}

type PrivateBinding = NonNullable<MachineFirewallTransitionIntentV1['privateWorkloadBindings']>['bindings'][number];

/** The one binding of a published port that is reached over a joined Network. */
function privateBinding(network: MachinePrivateNetworkObservationV1, port: Readonly<{
    requirementId: string; hostAddress: string | null | undefined; hostPort: number; containerPort: number }>): PrivateBinding | null {
    if (network.state !== 'ready' || !network.networkIdentity || !network.interfaceName || !network.sourceRanges.length
        || !port.hostAddress || !network.addresses.includes(port.hostAddress)) return null;
    return { exposure: { requirementId: port.requirementId, exposure: 'privateNetwork',
        providerId: 'kind' in network.provider ? network.provider.id : buildQualifiedPluginContributionKey(network.provider),
        networkIdentity: network.networkIdentity, hostAddress: port.hostAddress, hostPort: port.hostPort,
        containerPort: port.containerPort, protocol: 'tcp' },
        interfaceName: network.interfaceName, sourceRanges: network.sourceRanges };
}

/** The private shares that Happier's own deployments serve now. Each keeps its
 * Environment, so that its next deploy or removal replaces it. */
export function projectServedPrivateShares(publications: readonly DockerPublication[],
    privateNetworks: readonly MachinePrivateNetworkObservationV1[]): NonNullable<MachineFirewallTransitionIntentV1['privateWorkloadBindings']>[] {
    const shares = new Map<string, PrivateBinding[]>();
    for (const publication of publications) {
        const environmentId = publication.protocol === 'tcp' && publication.composeWorkingDirectory
            ? readDeploymentEnvironmentIdFromSourcePathForHost(publication.composeWorkingDirectory) : null;
        if (!environmentId) continue;
        const requirementId = `${publication.composeService ?? 'service'}-${publication.containerPort}`;
        const bindings = privateNetworks.flatMap(network => privateBinding(network, { ...publication, requirementId }) ?? []);
        if (bindings.length) shares.set(environmentId, [...(shares.get(environmentId) ?? []), ...bindings]);
    }
    // Docker lists containers by age; the declaration must not change with it.
    const order = (binding: PrivateBinding) => `${binding.exposure.hostAddress} ${binding.exposure.hostPort}`;
    return [...shares].sort(([left], [right]) => left < right ? -1 : 1).map(([environmentId, bindings]) =>
        ({ environmentId, bindings: bindings.sort((left, right) => order(left) < order(right) ? -1 : 1) }));
}

/** Match saved export intent to effective Compose ports and observed Networks. */
export function privateServicePublicationBindings(input: Readonly<{
    environmentId: string;
    exports: NonNullable<NonNullable<DeploymentEnvironmentContentV1['ownServer']>['serviceExports']>;
    services: NativeComposeRuntimeReview['services'];
    privateNetworks: readonly MachinePrivateNetworkObservationV1[];
}>): NonNullable<MachineFirewallTransitionIntentV1['privateWorkloadBindings']> {
    const bindings: NonNullable<MachineFirewallTransitionIntentV1['privateWorkloadBindings']>['bindings'] = [];
    for (const exported of input.exports) {
        if (exported.exposure !== 'privateNetwork') continue;
        // An additional wildcard or public bind would expose the same exported
        // service outside the reviewed private Network.
        const ports = input.services.find(service => service.name === exported.service)?.ports ?? [];
        const { port, hostPort } = readServicePublication(ports, exported);
        if (!DeploymentServiceExportV1Schema.shape.containerPort.safeParse(hostPort).success) return unavailable();
        const matched = input.privateNetworks.flatMap(network => {
            if (!exported.privateNetwork || network.networkIdentity !== exported.privateNetwork) return [];
            return privateBinding(network, { requirementId: exported.key, hostAddress: port.bindAddress, hostPort,
                containerPort: exported.containerPort }) ?? [];
        });
        // Connect consumes one concrete address per declared export. Ambiguous
        // effective publications cannot supply that reference.
        if (matched.length !== 1) return unavailable();
        bindings.push(matched[0]!);
    }
    return { environmentId: input.environmentId, bindings };
}
