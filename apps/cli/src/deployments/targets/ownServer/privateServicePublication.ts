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

function readServicePublication(input: ServicePublications, exported: ServicePublications['exports'][number], loopback = false) {
    const service = input.services.find(value => value.name === exported.service);
    const ports = (service?.ports ?? []).filter(port =>
        port.protocol === 'tcp' && Number(port.target) === exported.containerPort);
    const dual = exported.exposure === 'privateNetwork' && exported.transport?.kind === 'iroh';
    const selected = dual ? ports.filter(port => Boolean(port.bindAddress && isLiteralLoopbackHostname(port.bindAddress)) === loopback) : ports;
    if (ports.length !== (dual ? 2 : 1) || selected.length !== 1) return unavailable();
    const port = selected[0]!;
    const hostPort = Number(port.published);
    return { port, hostPort };
}

/** Iroh reaches an actual loopback publication and never installs a network permit. */
export function assertIrohServicePublications(input: ServicePublications
    & Pick<NativeComposeRuntimeReview, 'risks'>): void {
    for (const exported of input.exports) {
        if (exported.transport?.kind !== 'iroh') continue;
        if (input.risks.some(risk => risk.kind === 'host_network' && risk.service === exported.service)) return unavailable();
        const { port, hostPort } = readServicePublication(input, exported, true);
        // Omitted or zero asks Docker for an ephemeral port; inspection supplies
        // the positive assigned port before any connection can resolve.
        if (port.published !== null && port.published !== 0 && port.published !== '0'
            && !DeploymentServiceExportV1Schema.shape.containerPort.safeParse(hostPort).success) return unavailable();
        if (!port.bindAddress || !isLiteralLoopbackHostname(port.bindAddress)) return unavailable();
    }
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
        const { port, hostPort } = readServicePublication(input, exported);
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
