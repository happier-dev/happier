import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { expectedDeploymentContentOwner } from '../../deploymentContentOwner';
import { isDeepStrictEqual } from 'node:util';
import { homedir } from 'node:os';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { readCaddyExpectedIngressIpv4, readCaddyGeneratedAddressOffer, readCaddyWildcardAddressOffer } from '@happier-dev/cli-common/relayAccess';
import {
    observeNativeCaddyContainer, observeNativeCaddyIdlePorts, nativeCaddyProfile, connectNativeCaddyNetworks, createNativeCaddyAdminExchange, hashNativeCaddyPassword, checkNativeCaddyPortAvailability, chooseNativeCaddyPublicAddress,
    nativeCaddyTelemetryNetwork,
    type MachineSetupNativeCommand, type MachineSetupNativeCommandResult,
} from '@happier-dev/cli-common/machineSetup';
import {
    DeploymentDomainMachineTopologyV1Schema, deploymentDomainObservationProofPayloadV1, type DeploymentDomainMachineTopologyV1,
    DeploymentDomainFailureDetailsV1Schema, DeploymentDomainCaddyFailureV1Schema,
    deploymentDomainFailureFactsV1, type DeploymentDomainFailureStepV1, type DeploymentDomainFailureDetailsV1,
    type DeploymentDomainObservationBodyV1,
} from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { ActionExecutorContext, DeploymentDomainChildRpcV1, DeploymentDomainDiscoverChildRpcV1 } from '@happier-dev/protocol';
import type { DeploymentDomainDnsChildRpcV1, DeploymentDomainReviewChildRpcV1 } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import { isDeploymentDomainAddActionIdV1, isDeploymentDomainRemoveActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createActionExecuteFailureError, SAVED_CONTENT_AUTHORSHIP_REQUIRED, readActionFailureCauseV1, projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDeploymentTargetLinkForHost } from '../../readTargetLinkForHost';
import { environmentSecretBindingIdentityV1, type DeploymentEnvironmentDetailV1, type EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentDomainContentForHost, type OpenedDomainArtifact } from '../../readDomainForHost';
import { readDeploymentEnvironmentContentForHost } from '../../readEnvironmentForHost';
import { readDeploymentMachineForHost } from '../../readDeploymentMachineForHost';
import { readInstallationIdentityIfExistsSync, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProjectNativeInvocationCustody } from '@/workspaces/projectSetup/projectSetupExecution';
import { presentMachineAuthorityV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import { readNativeComposeEngine, retainNativeDockerContainerRemoval } from '@/daemon/local/services/launch/nativeComposeEngine';
import { machineNativeEffectAdmission } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { readNativeCaddyHostListeners, readNativeDefaultRouteAddress } from '@/machines/reachability/nativeCaddyHostListeners';
import { readNativeCaddyDnsReadiness, nativeCaddyDnsResult } from '@/machines/reachability/nativeCaddyDnsReadiness';
import { readNativeCaddyCertificateRenewal } from '@/machines/reachability/nativeCaddyCertificateRenewal';
import { readNativeComposeLogsForHost } from '@/daemon/local/services/launch/nativeComposeLogs';
import { openNativeDockerStream } from '@/daemon/local/services/launch/nativeDockerStream';
import { MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES } from '@/plugins/runtime/invocation/services/managedServiceNativeLogBudget';
import { createNativeCaddyRoutes } from '@/machines/reachability/nativeCaddyRoutes';
import type { StoredCredentials } from '@/persistence';
import { readDomainCaddyStartFirstLegs, selectDomainPublicCaddyServer, resolveDomainIngress, readDomainIngressMembersForHost, selectEdgeCaddyDomainRoute, selectPrivateCaddyOriginNetwork } from './domainRouteSelection';
import type { CaddyDomainRouteInput } from './caddyRouteMaterialization';
import { createNativeCaddyStartFirstRoutes } from '@/machines/reachability/nativeCaddyStartFirst';
import type { OwnServerDeploymentTargetHostInput, OwnServerDeploymentRuntime } from './ownServerDeploymentTarget';
import { withdrawFirewallPermitForHost } from './privateServicePublicationHost';
import { readEnvironmentDomainSecretLaunchAdmissionForHost } from '@/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost';
import { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import { notifyInstalledInfrastructureDeclarationChanged } from '@/daemon/local/services/launch/installedInfrastructureDeclarationChanges';
import { createCloudflareConnectorSetupSteps, createCloudflareConnectorRemovalSteps,
    ensureNativeCloudflareConnector, observeNativeCloudflareConnector, removeNativeCloudflareConnector,
    type MachineSetupApplyResultV1 } from '@happier-dev/cli-common/machineSetup';
import type { getMachineSetupDesiredV1 } from '@happier-dev/protocol';
import type { MachinePrivateNetworkObservationV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import { readMachineElevationReadiness, runElevatedMachineSetupIntent,
    type MachineElevationDependencies } from '@/machines/adminAccess/runElevatedEffect';
import { resolveMachineEffectCli } from '@/machines/adminAccess/machineEffectCli';
import type { MachineConnectorSecretMaterializationRequest } from '@/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost';
import { projectDeploymentException } from '@/deployments/deploymentFailure';
import { logger } from '@/ui/logger';
import type { DeploymentDomainContentV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { MachineCaddyPrivateBindingV1Schema } from '@happier-dev/protocol/machines/setup/machineFirewallV1';

/** Captured by the ApiMachine metadata owner, never a synthetic Machine RPC. */
export type DomainNativeSetupForHost = Readonly<{
    readDesired(): ReturnType<typeof getMachineSetupDesiredV1>;
    /** Asked without root; nothing about a firewall that is off needs administrator access. */
    isFirewallOn?(): Promise<boolean>;
    readPrivateNetworks?(): readonly MachinePrivateNetworkObservationV1[];
    elevation: Pick<MachineElevationDependencies, 'readPolicy' | 'observe' | 'spawn' | 'prompt' | 'emit'>;
    settleCaddyFirewall?(input: Omit<Parameters<typeof import('@/machines/reachability/machineReachabilityHost').settleMachineCaddyFirewallForHost>[0],
        'readDaemonProof'>): Promise<void>;
    settlePrivateWorkloadFirewall?(input: Omit<Parameters<typeof import('@/machines/reachability/machineReachabilityHost').settleMachinePrivateWorkloadFirewallForHost>[0],
        'readDaemonProof'>): Promise<void>;
}>;

type DomainJob = DeploymentDomainChildRpcV1 | DeploymentDomainDiscoverChildRpcV1 | DeploymentDomainDnsChildRpcV1 | DeploymentDomainReviewChildRpcV1;
const refuse = (code: string, details?: unknown, failureCause?: ActionFailureCauseV1): never => {
    // A fresh, fixed-message stack names the producer even when it supplied no
    // typed diagnostics. Never log the thrown message, arguments or native output.
    logger.warnLocalFile('[Deployment] Domain native step refused', {
        phase: 'deployment.domain.native_execution', callSite: new Error('Domain native refusal').stack,
    });
    throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code, error: code }), { ...(details === undefined ? {} : { details }), ...(failureCause ? { failureCause } : {}) });
};
const failure = (job: DomainJob, errorCode: string, details?: unknown, failureCause?: ActionFailureCauseV1) => {
    const parsed = DeploymentDomainFailureDetailsV1Schema.safeParse(details);
    const result = { ok: false as const, errorCode, error: errorCode,
        details: parsed.success && 'step' in parsed.data && parsed.data.step !== 'native_execution' ? parsed.data : projectDeploymentFailureRecoveryV1({
            ...(parsed.success ? parsed.data : details && typeof details === 'object' && !Array.isArray(details) ? details : {}),
            environmentId: job.input.environmentId, domainId: 'domainId' in job.input ? job.input.domainId : undefined, step: 'native_execution' as const,
        }, errorCode === 'private_scope_unenforceable' ? errorCode : undefined),
        failureCause: failureCause ?? projectActionFailureCauseV1({ code: errorCode }, 'deployment.domain.native_execution') };
    // The file-log boundary projects only closed native facts, not arbitrary
    // remedies, provider output, exception codes or other private content.
    const native = DeploymentDomainCaddyFailureV1Schema.safeParse(result.details && 'failure' in result.details
        ? result.details.failure : undefined);
    logger.warnLocalFile('[Deployment] Domain native operation failed', {
        phase: 'deployment.domain.native_execution', kind: job.kind, actionId: job.actionId,
        environmentId: job.input.environmentId, domainId: 'domainId' in job.input ? job.input.domainId : undefined,
        ...(native.success ? { requiredFact: native.data.requiredFact, stepId: native.data.stepId,
            nativeCommand: native.data.nativeCommand, containerExitCode: native.data.containerExitCode,
            containerError: native.data.containerError, port: native.data.port, errorCode: native.data.errorCode } : {}),
    });
    return result;
};
const serviceUnavailable = (job: Exclude<DomainJob, DeploymentDomainDnsChildRpcV1>, step: DeploymentDomainFailureStepV1): never => refuse('service_unavailable', {
    environmentId: job.input.environmentId, domainId: job.input.domainId,
    step, requiredFact: deploymentDomainFailureFactsV1[step],
    remedy: 'Inspect the Environment Machine services, restore the unavailable service, then retry the Domain operation.',
} satisfies DeploymentDomainFailureDetailsV1, {
    phase: `deployment.domain.${step}`, errorClass: 'Error', errorCode: 'service_unavailable', httpStatus: null,
});

/** Deployment cutover consumes the same complete Domain inventory and native
 * Caddy writer as Domain activation. No replica/route inventory lives here. */
export function createOwnServerStartFirstRoutesForHost(host: Readonly<{
    credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string;
    open(id: string, context: ActionExecutorContext): Promise<OpenedDomainArtifact | null>;
    list: Parameters<typeof readDomainCaddyStartFirstLegs>[0]['list'];
    openMany?(ids: readonly string[], context: ActionExecutorContext):
        Promise<readonly PromiseSettledResult<OpenedDomainArtifact | null>[]>;
}>): NonNullable<OwnServerDeploymentTargetHostInput['readStartFirstRoutes']> {
    return async (request, input) => {
        const identity = readInstallationIdentityIfExistsSync();
        if (!identity || identity.installationId !== input.installationId) return refuse('target_mismatch');
        const run = async (command: MachineSetupNativeCommand): Promise<MachineSetupNativeCommandResult> => {
            const result = await input.docker.run(command.args, command.signal ?? input.signal, command.inputBytes);
            return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
        };
        // A positively empty Domain inventory needs no installed Caddy. Defer
        // its actual observation until the inventory owner encounters a leg.
        // Cutover reads only adminSocketPath, containerId and networkNames, so
        // it needs no Home round-trip for private reachability networks.
        const observeCaddy = async () => {
            const caddy = await observeNativeCaddyContainer({}, { run, signal: input.signal });
            if (caddy.status !== 'ready') return refuse(caddy.status === 'unavailable' ? caddy.reason : 'native_route_unavailable',
                caddy.status === 'unavailable' ? caddy.details : undefined);
            return caddy;
        };
        let observation: ReturnType<typeof observeCaddy> | undefined;
        const caddy = () => observation ??= observeCaddy();
        const routes = createNativeCaddyRoutes({ machineId: host.machineId, installationId: input.installationId,
            privateKey: decodeBase64(identity.privateKey, 'base64url'),
            exchange: async exchange => createNativeCaddyAdminExchange((await caddy()).adminSocketPath)(exchange) });
        const { openMany } = host;
        const context = { ...request.context, signal: input.signal };
        const openArtifacts = openMany
            ? (ids: readonly string[]) => openMany(ids, context)
            : (ids: readonly string[]) => mapWithConcurrency(ids, 4, id =>
                host.open(id, context).then(
                    value => ({ status: 'fulfilled' as const, value }),
                    reason => ({ status: 'rejected' as const, reason }),
                ));
        const inventory = await readDomainCaddyStartFirstLegs({ serverId: host.serverId,
            environmentId: request.input.environmentId, targetLinkId: request.input.targetLinkId,
            machineId: host.machineId, installationId: input.installationId, dockerEngineId: input.docker.engineId,
            affectedServices: [...input.affectedServices], list: host.list,
            open: id => host.open(id, context),
            openMany: openArtifacts,
            routes, signal: input.signal });
        if (inventory.kind !== 'ready') return refuse(inventory.reason);
        const adapter = createNativeCaddyStartFirstRoutes({ routes, legs: inventory.legs });
        return { switch: cutover => machineNativeEffectAdmission.runStage(input.context, async () => {
            if (inventory.legs.length) {
                const observed = await caddy();
                const affected = new Set(inventory.legs.map(leg => leg.route.domain.target.service));
                const connected = await connectNativeCaddyNetworks({ containerId: observed.containerId,
                    observedNetworkNames: observed.networkNames,
                    networkNames: cutover.candidate.services.filter(service => affected.has(service.service))
                        .flatMap(service => service.replicas.flatMap(replica => [...replica.networks])) },
                    { run, signal: cutover.signal ?? input.signal });
                if (connected.status !== 'ready') return { kind: 'unavailable' as const, reason: connected.reason, details: connected.details };
            }
            return adapter.switch(cutover);
        }) };
    };
}

/** Installed Domain work borrows P30's native transport and managed-service observations. */
export function createOwnServerDomainNative(host: Readonly<{
    credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string; machineId: string;
    installedCredentials?: StoredCredentials;
    readMachine?: (machineId: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<import('@/api/types').Machine | null>;
    runtime?: Pick<OwnServerDeploymentRuntime, 'prepareDomainCaddy'>;
    captureNativeSetup?(): DomainNativeSetupForHost;
    ensureServiceObservations?: import('@/plugins/runtime/invocation/services/environmentServiceRecovery').EnsureEnvironmentServices;
    acquirePluginRuntimeRegistryLease?(): Promise<PluginRuntimeRegistryLease>;
    open(id: string, context: ActionExecutorContext, expectedOwner?: ArtifactOwnerV1): Promise<OpenedDomainArtifact | null>;
    readEnvironment: import('./ownServerDeploymentTarget').OwnServerDeploymentTargetHostInput['readEnvironment'];
    readReceipt: import('./ownServerDeploymentTarget').OwnServerDeploymentTargetHostInput['readReceipt'];
}>) {
    function requireInstallation(job: DomainJob, signal: AbortSignal) {
        signal.throwIfAborted();
        const identity = readInstallationIdentityIfExistsSync();
        if (!identity || job.machineId !== host.machineId || job.installationId !== identity.installationId
            || job.input.serverId !== host.serverId) return refuse('target_mismatch');
        return identity;
    }
    function requireDomainEngine(docker: Pick<ProjectNativeDockerPort, 'engineKind'>) {
        if (presentMachineAuthorityV1({ engine: docker.engineKind }).deployment.domains === 'unavailableDockerDesktop') {
            return refuse('unsupported_platform');
        }
    }
    async function readInstalledDocker(custody: ReturnType<typeof createProjectNativeInvocationCustody>, signal: AbortSignal) {
        // The installed Machine profile selects Docker. The engine id is an admission key, never a URI.
        const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
        const io = createProjectNativeIo().environmentIo.createInvocation({ signal, retainCapture: custody.retain });
        const profile = { io, command: 'docker', prefix: [], cwd: homedir(), env, signal };
        const engine = await readNativeComposeEngine(profile);
        return { engineId: engine.id, engineKind: engine.kind, engineRootless: engine.rootless,
            removeOwnedContainer: retainNativeDockerContainerRemoval(profile), run: (args: readonly string[], nativeSignal?: AbortSignal, inputBytes?: Uint8Array) => io.run({
                command: profile.command, args, cwd: profile.cwd, env: profile.env, signal: nativeSignal ?? signal,
                ...(inputBytes ? { stdin: inputBytes } : {}),
            }),
            async readRecentLogs(containerId: string): Promise<Readonly<{ text: string; truncated: boolean }> | null> {
                const result = await readNativeComposeLogsForHost({ containerIds: [containerId],
                    open: nativeSignal => openNativeDockerStream({ command: profile.command, args: [], cwd: profile.cwd,
                        env: profile.env, release() {} }, profile.prefix, ['system', 'dial-stdio'], nativeSignal ?? signal),
                    run: (args, nativeSignal) => io.run({ command: profile.command, args, cwd: profile.cwd,
                        env: profile.env, signal: nativeSignal ?? signal }),
                }, { kind: 'read', signal, maxBytes: MANAGED_SERVICE_NATIVE_LOG_PAGE_BYTES });
                return result.kind === 'page' ? result.page : null;
            },
        };
    }
    async function acquire(job: DomainJob, context: ActionExecutorContext) {
        const signal = context.signal ?? new AbortController().signal;
        const identity = requireInstallation(job, signal);
        const reviewing = job.kind === 'domainReview';
        const removing = job.kind === 'domain' ? !job.capture.desired : isDeploymentDomainRemoveActionIdV1(job.actionId);
        const observing = job.kind === 'domain' && job.actionId === 'deployments.domains.verify';
        const withoutWorkload = removing || observing || job.kind === 'domainDns';
        const domainWorkloadRefs = job.kind === 'domain' && !withoutWorkload
            && job.capture.environmentContent && job.capture.targetLinkContent && job.topology
            ? { domainRef: job.capture.content, environmentRef: job.capture.environmentContent, linkRef: job.capture.targetLinkContent }
            : undefined;
        const discoveryEnvironment = job.kind === 'domainDiscover' || reviewing
            ? await host.readEnvironment({ environmentId: job.input.environmentId, targetLinkId: job.input.targetLinkId,
                targetLinkScope: 'selected', context }) : undefined;
        const environmentOwner = discoveryEnvironment?.environment.owner ?? (job.kind === 'domain' ? job.environmentOwner : undefined);
        const expectedOwner = expectedDeploymentContentOwner(context, environmentOwner);
        let prefetched: readonly PromiseSettledResult<OpenedDomainArtifact | null>[] | undefined;
        if (domainWorkloadRefs) {
            prefetched = await mapWithConcurrency([
                domainWorkloadRefs.domainRef.contentArtifactId,
                domainWorkloadRefs.environmentRef.contentArtifactId,
                domainWorkloadRefs.linkRef.contentArtifactId,
            ], 4, id => host.open(id, context, expectedOwner).then(
                value => ({ status: 'fulfilled' as const, value }),
                reason => ({ status: 'rejected' as const, reason }),
            ));
        }
        const unwrapSettled = (result: PromiseSettledResult<OpenedDomainArtifact | null>): OpenedDomainArtifact | null => {
            if (result.status === 'rejected') throw result.reason;
            return result.value;
        };
        const capturedEnvironment = prefetched ? unwrapSettled(prefetched[1]!) : null;
        const retainedEnvironment = domainWorkloadRefs ? readDeploymentEnvironmentContentForHost({
            ...domainWorkloadRefs.environmentRef, environmentId: job.input.environmentId, owner: environmentOwner,
        }, capturedEnvironment, context) : undefined;
        if (retainedEnvironment && !retainedEnvironment.ok)
            return refuse(retainedEnvironment.error, undefined, retainedEnvironment.failureCause);
        const opened = (job.kind === 'domainDns' || reviewing) && 'content' in job.input
            ? { ok: true as const, content: job.input.content } : await (async () => {
            const reference = job.kind === 'domain' ? job.capture.content : job.input;
            if (!('contentArtifactId' in reference)) return refuse('invalid_action_transport_input');
            const document = prefetched ? unwrapSettled(prefetched[0]!) : await host.open(reference.contentArtifactId, context, expectedOwner);
            return readDeploymentDomainContentForHost(reference, document, context, { id: job.input.environmentId, owner: environmentOwner },
                { actionId: job.actionId, ...(job.kind === 'domain' ? { placement: job.capture } : {}) });
        })();
        if (!opened.ok) return refuse(opened.error, undefined, opened.failureCause);
        if (opened.content.hostname === null && job.kind !== 'domainDns') return refuse('target_mismatch');
        const domain: DeploymentDomainContentV1 = opened.content;
        const telemetryApp = job.kind === 'domainDiscover' || reviewing ? job.telemetryApp : job.kind === 'domain'
            ? job.topology?.machines.find(machine => machine.machineId === host.machineId
                && machine.installationId === identity.installationId)?.telemetryApp : undefined;
        let environmentContent: DeploymentEnvironmentDetailV1['content'] | undefined;
        const plainContent = discoveryEnvironment?.plainContent
            ?? (capturedEnvironment?.encryptionMode === 'plain' ? true : undefined);
        let namedTunnel = false;
        let members: Array<{ machineId: string; installationId: string; state: 'active' }> = [];
        if (job.kind === 'domainDiscover' || reviewing) {
            const environment = discoveryEnvironment!;
            const link = environment.targetLinks.find(item => item.targetLink.id === job.input.targetLinkId)?.targetLink;
            if (!link || link.targetKind !== 'ownServer') return refuse('target_mismatch');
            environmentContent = environment.content;
            if (domain.target.kind === 'telemetry') {
                const collectorMachineId = reviewing ? job.telemetryMachineId : job.input.telemetryMachineId;
                if (!collectorMachineId || collectorMachineId !== environment.environment.telemetryMachineId) return refuse('target_mismatch');
                members = telemetryApp || collectorMachineId === host.machineId
                    ? [{ machineId: host.machineId, installationId: identity.installationId, state: 'active' }] : [];
            } else members = (await readDomainIngressMembersForHost(link,
                'membershipMachines' in job.input ? job.input.membershipMachines : undefined, context, host.readReceipt)).map(member => ({
                machineId: member.machineId, installationId: member.installationId, state: 'active' }));
        } else if (job.kind === 'domain' && !withoutWorkload) {
            // Accepted work consumes its exact admitted private inputs, never a
            // fresh Source ACL, mutable head reference or target membership.
            if (!domainWorkloadRefs || !prefetched || !retainedEnvironment || !job.topology) return refuse('target_mismatch');
            const link = readDeploymentTargetLinkForHost(domainWorkloadRefs.linkRef, unwrapSettled(prefetched[2]!), context,
                { id: job.input.environmentId, owner: environmentOwner });
            if (!link.ok) return refuse(link.error, undefined, link.failureCause);
            environmentContent = retainedEnvironment.content;
            members = job.topology.members.map(member => ({ ...member, state: 'active' }));
        }
        if (environmentContent) {
            const resolved = resolveDomainIngress(domain, environmentContent.ingress);
            if (resolved.status === 'unavailable') return refuse(resolved.reason, resolved.details);
            environmentContent = { ...environmentContent, ingress: resolved.ingress };
            namedTunnel = resolved.selection !== null;
        }
        const member = members.find(member => member.machineId === host.machineId && member.installationId === identity.installationId);
        const telemetry = domain.target.kind === 'telemetry';
        const nativeService = member && (!telemetry || telemetryApp);
        const serviceName = telemetryApp?.serviceName ?? domain.target.service;
        const serviceEnvironmentId = telemetryApp?.environmentId ?? job.input.environmentId;
        if (!reviewing && !withoutWorkload && nativeService) await host.ensureServiceObservations?.({
            environmentId: serviceEnvironmentId, composeService: serviceName,
        });
        const lease = withoutWorkload ? undefined
            : await (host.acquirePluginRuntimeRegistryLease ?? acquireAuthoritativePluginRuntimeRegistryLease)();
        const custody = createProjectNativeInvocationCustody({ signal });
        try {
            const service = !withoutWorkload && nativeService ? lease!.registry.projectManagedServices.listProjectServices().find(service =>
                service.kind === 'environment' && service.environmentId === serviceEnvironmentId
                && service.composeService === serviceName && service.machineId === host.machineId) : undefined;
            let docker: ProjectNativeDockerPort;
            let readRecentLogs: Awaited<ReturnType<typeof readInstalledDocker>>['readRecentLogs'] | undefined;
            if (job.kind !== 'domainDns' && !withoutWorkload && nativeService) {
                if (!service?.readNativeDocker) return serviceUnavailable(job, 'service_docker');
                docker = await service.readNativeDocker({ signal });
            } else {
                const installed = await readInstalledDocker(custody, signal);
                docker = installed;
                readRecentLogs = installed.readRecentLogs;
            }
            requireDomainEngine(docker);
            if (job.kind === 'domain' && job.capture.dockerEngineId !== docker.engineId) return refuse('target_mismatch');
            const run = async (command: MachineSetupNativeCommand): Promise<MachineSetupNativeCommandResult> => {
                const result = await docker.run(command.args, command.signal ?? signal, command.inputBytes);
                return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
            };
            const needsPrivateNetwork = job.kind === 'domain' && (job.observeTopology
                || observing && telemetry && job.capture.desired && job.capture.listener === 'privateOrigin');
            const admittedPrivateNetworks = job.kind === 'domain' && !withoutWorkload && !needsPrivateNetwork
                ? job.topology?.machines.find(item => item.machineId === host.machineId
                    && item.installationId === identity.installationId && item.dockerEngineId === docker.engineId)?.privateNetworks
                : undefined;
            const machine = admittedPrivateNetworks !== undefined || (withoutWorkload && !needsPrivateNetwork) ? null
                : await readDeploymentMachineForHost(host, host.machineId, { signal });
            const privateNetworks = admittedPrivateNetworks ?? machine?.daemonState?.reachability?.privateNetworks ?? [];
            const observed = service?.readNativeContainers?.()
                ?? (job.kind !== 'domainDns' && !withoutWorkload && nativeService
                    ? await service?.refreshNativeContainers?.({ signal }) : undefined);
            const replicas = job.kind === 'domainDns' ? [] : observed?.filter(container => container.service === serviceName).map(container => {
                if (!container.containerName || !container.networkNames) return serviceUnavailable(job, 'container_identity');
                return { containerName: container.containerName, networkNames: [...container.networkNames] };
            }) ?? [];
            if (job.kind !== 'domainDns' && !withoutWorkload && nativeService && !replicas.length) return serviceUnavailable(job, 'service_replicas');
            const observeCaddy = (privateBinding?: import('@happier-dev/cli-common/machineSetup').NativeCaddySetupInput['privateBinding']) =>
                observeNativeCaddyContainer({ privateNetworks, privateBinding }, { run, signal });
            const capture = job.kind === 'domain' && job.capture.desired && job.capture.listener === 'privateOrigin' ? job.capture : undefined;
            const collectorPlacement = telemetry && capture;
            const readsOrdinaryPlacement = !telemetry && member && (job.kind === 'domainDiscover' || reviewing);
            const savedPlacement = (capture || readsOrdinaryPlacement) && domain.privatePlacementBindings?.find(item =>
                item.machineId === host.machineId && item.installationId === identity.installationId
                && item.dockerEngineId === docker.engineId && (!capture || item.nativeServer === capture.placement.nativeServer));
            const savedBinding = savedPlacement ? savedPlacement.binding : undefined;
            const discoveryBinding = capture && job.kind === 'domain' && !observing
                ? job.topology?.machines.find(item => item.machineId === host.machineId && item.installationId === identity.installationId
                    && item.dockerEngineId === docker.engineId)?.settledPrivateBinding : undefined;
            if (collectorPlacement && discoveryBinding && !isDeepStrictEqual(discoveryBinding, savedBinding)) return refuse('private_scope_unenforceable', { requiredFact: 'collectorPrivatePlacementBinding' });
            if (collectorPlacement && observing && !savedBinding)
                return refuse('private_scope_unenforceable', { requiredFact: 'collectorPrivatePlacementBinding' });
            let settledPrivateBinding = discoveryBinding ?? savedBinding;
            let caddy = await observeCaddy(settledPrivateBinding);
            if (readsOrdinaryPlacement && savedPlacement && caddy.status === 'ready') {
                const privateOrigins = caddy.privateOrigins?.filter(origin => origin.serverId === savedPlacement.nativeServer);
                caddy = { ...caddy, privateOrigins };
                if (!privateOrigins?.length) settledPrivateBinding = undefined;
            }
            const retainedCaddy = caddy.status === 'ready' ? caddy : undefined;
            const standaloneTelemetry = telemetry && !telemetryApp;
            // Only an admitted Domain add prepares or reconciles infrastructure. Verify,
            // removal and deployment observations retain their read-only paths.
            const membershipReplay = 'membershipDeploymentId' in job.input && job.input.membershipDeploymentId !== undefined;
            const telemetryReconcile = telemetry && 'telemetryMachineId' in job.input && job.input.telemetryMachineId !== undefined;
            const servesPublicly = !!environmentContent && (!environmentContent.ingress
                || environmentContent.ingress.kind === 'edgeCaddy' && environmentContent.ingress.edgeMachineId === host.machineId);
            // The firewall lets through only ports that serve an address, so the first one asks again.
            const portsTakenBack = async () => {
                if (!retainedCaddy || !await host.captureNativeSetup?.().isFirewallOn?.()) return false;
                const idle = await observeNativeCaddyIdlePorts({}, { run, signal });
                return servesPublicly && nativeCaddyProfile.publicPortRequirements.some(port => idle.has(port.containerPort))
                    || idle.has(nativeCaddyProfile.portRequirement.containerPort) && privateNetworks.some(network => network.state === 'ready')
                        && (telemetry || members.length > 1 || environmentContent?.ingress?.kind === 'edgeCaddy' && !servesPublicly);
            };
            const needsCaddySetup = (!telemetry || !membershipReplay || telemetryReconcile) && (job.kind === 'domainDiscover' || reviewing) && isDeploymentDomainAddActionIdV1(job.actionId) && !!member && !!environmentContent
                && ((telemetry || environmentContent.ingress?.kind === 'edgeCaddy' && !retainedCaddy?.privateOrigins?.length)
                    && privateNetworks.some(network => network.state === 'ready')
                    || caddy.status === 'needs_setup' || caddy.status === 'stopped'
                    || caddy.status === 'unavailable' && caddy.reason === 'required_fact_unavailable'
                    || retainedCaddy && ((!telemetry && retainedCaddy.containerOrigins?.length === 0)
                        || standaloneTelemetry && !retainedCaddy.networkNames.includes(nativeCaddyTelemetryNetwork)
                        || replicas.some(replica => replica.networkNames.some(name => !retainedCaddy.networkNames.includes(name)))
                        || servesPublicly && !retainedCaddy.servers.some(server => server.tls && server.endpoints.length))
                    || await portsTakenBack());
            if (!reviewing && needsCaddySetup && environmentContent) {
                const setup = host.captureNativeSetup?.();
                if (!setup) return refuse('admin_access_unavailable');
                const admin = await setup.elevation.observe();
                const daemonGroupId = process.getgid?.();
                if (!admin.daemonPrimaryGroup || daemonGroupId === undefined) return refuse('required_fact_unavailable',
                    { requiredFact: admin.daemonPrimaryGroup ? 'daemonPrimaryGroupId' : 'daemonPrimaryGroup' });
                const rootlessDaemonUsername = docker.engineRootless ? admin.daemonUsername : undefined;
                if (docker.engineRootless && !rootlessDaemonUsername)
                    return refuse('required_fact_unavailable', { requiredFact: 'daemonUsername' });
                const prepared = host.runtime?.prepareDomainCaddy?.({ domain: domain, environment: environmentContent,
                    replicas, retainedCaddy, stoppedPublicBindings: caddy.status === 'stopped' ? caddy.publicBindings : undefined,
                    privateNetworks, publicAddress: await chooseNativeCaddyPublicAddress({ privateNetworks },
                        { run, signal, readLocalListeners: readNativeCaddyHostListeners, readDefaultRouteAddress: readNativeDefaultRouteAddress }), daemonGroup: admin.daemonPrimaryGroup, daemonGroupId,
                    ...(rootlessDaemonUsername ? { rootlessDaemonUsername } : {}) });
                if (!prepared) return refuse('native_route_unavailable');
                if (prepared.status !== 'ready') return refuse(prepared.reason, 'details' in prepared ? prepared.details : undefined);
                // The native binding owner observes conflicts before administrator
                // setup, firewall or Docker mutations. Apply consumes this once.
                const ports = await checkNativeCaddyPortAvailability(prepared.input, { run, signal, readLocalListeners: readNativeCaddyHostListeners });
                if (ports.status !== 'ready') return refuse(ports.reason, ports.details);
                const ready = await prepared.ensure({ setup, context, actionId: job.actionId,
                    installationId: identity.installationId, dockerEngineId: docker.engineId, run, signal });
                if (ready.status !== 'ready') return refuse('reason' in ready ? ready.reason : 'native_route_unavailable',
                    'details' in ready ? ready.details : undefined);
                settledPrivateBinding = prepared.input.privateBinding
                    ? MachineCaddyPrivateBindingV1Schema.parse(prepared.input.privateBinding) : undefined;
                caddy = await observeCaddy(settledPrivateBinding);
            }
            let privatePlacementRefusal: Extract<NonNullable<DeploymentDomainObservationBodyV1['networkExposure']>, { kind: 'unavailable' }> | undefined;
            const matchingPrivateOrigin = collectorPlacement && caddy.status === 'ready' && caddy.privateOrigins?.some(origin =>
                origin.serverId === collectorPlacement.placement.nativeServer);
            if (collectorPlacement && caddy.status === 'ready' && !matchingPrivateOrigin) {
                const reason = 'private_scope_unenforceable';
                if (job.kind === 'domain' && isDeploymentDomainAddActionIdV1(job.actionId) && !namedTunnel) {
                    // Settle this capture as unavailable so the controller can still apply its public sibling.
                    const requiredFact = privateNetworks.some(network => network.state === 'ready' && network.interfaceName)
                        ? 'privateCaddyListener' : 'reachabilityPosture';
                    const { remedy } = projectDeploymentFailureRecoveryV1({ requiredFact }, reason);
                    privatePlacementRefusal = { kind: 'unavailable', reason, requiredFact, remedy };
                } else if (observing || savedBinding) return refuse(reason, { requiredFact: 'collectorPrivatePlacementBinding' });
            }
            if (caddy.status !== 'ready' && job.kind !== 'domainDns' && !reviewing) return refuse(caddy.status === 'unavailable' ? caddy.reason : 'native_route_unavailable',
                caddy.status === 'unavailable' ? caddy.details : undefined);
            if (job.kind === 'domain' && caddy.status === 'ready' && !caddy.servers.some(server => server.serverId === job.capture.placement.nativeServer
                && (job.capture.listener === 'public' ? server.tls : !server.tls && server.automaticHttpsDisabled))) return refuse('target_mismatch');
            let telemetryBridge: DeploymentDomainMachineTopologyV1['telemetryBridge'];
            if (!privatePlacementRefusal && !reviewing && standaloneTelemetry && member && !withoutWorkload && caddy.status === 'ready') {
                const acquireEndpoint = lease?.registry.acquireTelemetryCollectorDomainEndpoint;
                if (!caddy.networkNames.includes(nativeCaddyTelemetryNetwork) || !acquireEndpoint) return serviceUnavailable(job, 'route_upstreams');
                const { host, port, networkId } = await acquireEndpoint({
                    docker, engine: { id: docker.engineId, kind: docker.engineKind ?? 'unknown' }, networkId: nativeCaddyTelemetryNetwork,
                });
                telemetryBridge = { host, port, networkId };
            }
            // A named Tunnel Add applies connector setup on each active member
            // even when its existing Caddy needs no changes.
            const needsNativeSetup = needsCaddySetup || reviewing && namedTunnel && !!member;
            return { identity, signal, environmentContent, plainContent, members, domain, docker, run, caddy, needsNativeSetup, privatePlacementRefusal, readRecentLogs,
                get topology() { return DeploymentDomainMachineTopologyV1Schema.parse({ machineId: host.machineId,
                    installationId: identity.installationId, dockerEngineId: docker.engineId, privateNetworks, caddy, replicas,
                    ...(telemetryBridge ? { telemetryBridge } : {}), ...(telemetryApp ? { telemetryApp } : {}),
                    ...(settledPrivateBinding ? { settledPrivateBinding } : {}) }); },
                async release() { try { await custody.release(); } finally { custody.dispose(); await lease?.release(); } } };
        } catch (error) {
            try { await custody.release(); } finally { custody.dispose(); await lease?.release(); }
            throw error;
        }
    }
    async function discover(job: DeploymentDomainDiscoverChildRpcV1, context: ActionExecutorContext) {
        const acquired = await acquire(job, context);
        try { return acquired.topology; } finally { await acquired.release(); }
    }
    async function review(job: DeploymentDomainReviewChildRpcV1, context: ActionExecutorContext) {
        const acquired = await acquire(job, context);
        try {
            if (!acquired.needsNativeSetup) return { status: acquired.caddy.status === 'ready' ? 'notNeeded' : 'unavailable' };
            const setup = host.captureNativeSetup?.();
            if (!setup) return { status: 'unavailable' };
            const readiness = await readMachineElevationReadiness(setup.elevation);
            if (readiness === 'mode_none' || readiness === 'not_preauthorized') return { status: 'accessRequired' };
            if (readiness === 'platform_unsupported') return { status: 'unavailable' };
            return { status: readiness === 'ask' ? 'attendanceRequired' : 'authorized' };
        } finally { await acquired.release(); }
    }
    async function preview(job: DeploymentDomainDnsChildRpcV1, context: ActionExecutorContext) {
        if (job.input.content.hostname === null) {
            const signal = context.signal ?? new AbortController().signal;
            requireInstallation(job, signal);
            const custody = createProjectNativeInvocationCustody({ signal });
            try {
                requireDomainEngine(await readInstalledDocker(custody, signal));
                const wildcardSuffix = 'wildcardSuffix' in job.input.content ? job.input.content.wildcardSuffix : undefined;
                return { ok: true as const, environmentId: job.input.environmentId,
                    addressOffer: wildcardSuffix === undefined ? readCaddyGeneratedAddressOffer()
                        : await readCaddyWildcardAddressOffer(wildcardSuffix) };
            } finally {
                try { await custody.release(); } finally { custody.dispose(); }
            }
        }
        const acquired = await acquire(job, context);
        try {
            const { identity, caddy, domain, signal } = acquired;
            const { hostname } = job.input.content;
            const expectedIpv4 = domain.addressKind === 'generatedCaddy' ? readCaddyExpectedIngressIpv4(hostname) : null;
            const selection = selectDomainPublicCaddyServer({ machineId: host.machineId, caddy });
            if (selection.status !== 'ready' || caddy.status !== 'ready') {
                const basis = { observer: { machineId: host.machineId, installationId: identity.installationId },
                    vantage: 'sameMachine' as const, signal, startedAt: Date.now() };
                const health = await readNativeCaddyDnsReadiness(hostname, basis, async () =>
                    nativeCaddyDnsResult(basis, 'unknown', 'dns_public_listener_unavailable'), expectedIpv4);
                return { ok: true as const, environmentId: job.input.environmentId,
                    dnsComparison: health.dnsComparison,
                    dnsHealth: { status: health.status, cause: health.cause, evidence: health.evidence } };
            }
            const native = createNativeCaddyRoutes({ machineId: host.machineId, installationId: identity.installationId,
                privateKey: decodeBase64(identity.privateKey, 'base64url'),
                exchange: createNativeCaddyAdminExchange(caddy.adminSocketPath) });
            const health = await native.checkDnsReadiness({ hostname,
                nativeServer: selection.nativeServer, listener: 'public', signal, expectedIpv4 });
            if (!('status' in health)) return refuse('reason' in health ? health.reason : 'native_route_unavailable',
                'details' in health ? health.details : undefined, 'failureCause' in health ? health.failureCause : undefined);
            return { ok: true as const, environmentId: job.input.environmentId,
                dnsComparison: health.dnsComparison,
                dnsHealth: { status: health.status, cause: health.cause, evidence: health.evidence } };
        } finally { await acquired.release(); }
    }
    async function execute(job: DeploymentDomainChildRpcV1, context: ActionExecutorContext) {
        const acquired = await acquire(job, context);
        try {
            const { domain: content, signal, identity } = acquired;
            if (content.hostname === null) return refuse('target_mismatch');
            const domain = { ...content, hostname: content.hostname };
            const signObservation = (observation: DeploymentDomainObservationBodyV1) => ({ ...observation,
                proof: signMachineInstallationProof({ payload: deploymentDomainObservationProofPayloadV1({
                    expectedDomainRevision: job.expectedDomainRevision, observation }), privateKey: identity.privateKey }) });
            if (acquired.privatePlacementRefusal) return signObservation({
                capture: job.capture, state: 'warning', networkExposure: acquired.privatePlacementRefusal,
            });
            const { topology } = acquired;
            const machines = job.topology?.machines ?? [topology];
            const members = acquired.members.map(member => ({ machineId: member.machineId, state: member.state,
                caddy: machines.find(machine => machine.machineId === member.machineId && machine.installationId === member.installationId)?.caddy
                    ?? { status: 'unavailable' as const, reason: 'required_fact_unavailable' as const } }));
            const native = createNativeCaddyRoutes({ machineId: host.machineId, installationId: identity.installationId,
                privateKey: decodeBase64(identity.privateKey, 'base64url'), exchange: createNativeCaddyAdminExchange(topology.caddy.adminSocketPath) });
            const basicAuth = domain.basicAuth ? [{ username: domain.basicAuth.username }] : undefined;
            const publicTls = domain.tls?.kind === 'custom' ? { kind: 'custom' as const } : { kind: 'managed' as const };
            const routeIdentity = { domainId: job.input.domainId, domain, listener: job.capture.listener,
                ...(basicAuth ? { basicAuth } : {}), ...(job.capture.listener === 'public' ? { publicTls } : {}) };
            const signServingObservation = async (observation: DeploymentDomainObservationBodyV1) => {
                const active = observation.state === 'active';
                if (job.capture.listener !== 'public') {
                    // The connector effect/observation above proves the named public tunnel is running.
                    const tunnelRoute = connector && domain.cloudflarePreparation?.owned.some(route => route.hostname === domain.hostname);
                    return signObservation({ ...observation, ...(tunnelRoute && active ? { publicHttpsVerified: true } : {}) });
                }
                const verifying = job.actionId === 'deployments.domains.verify';
                const health = await native.checkDnsReadiness({ hostname: domain.hostname,
                    nativeServer: job.capture.placement.nativeServer, listener: job.capture.listener, signal,
                    expectedIpv4: domain.addressKind === 'generatedCaddy' ? readCaddyExpectedIngressIpv4(domain.hostname) : null });
                if (!('status' in health)) return refuse('reason' in health ? health.reason : 'native_route_unavailable',
                    'details' in health ? health.details : undefined, 'failureCause' in health ? health.failureCause : undefined);
                const signed = signObservation({ ...observation,
                    state: health.status === 'up' ? observation.state : 'warning',
                    ...(health.status === 'up' && active ? { publicHttpsVerified: true } : {}),
                    dnsHealth: { status: health.status, cause: health.cause, evidence: health.evidence } });
                return verifying ? { ...signed, dnsComparison: health.dnsComparison } : signed;
            };
            const connector = job.cloudflareConnector;
            const settleConnector = async (remove: boolean) => {
                if (!connector) return;
                const tunnelId = domain.cloudflarePreparation?.tunnelId;
                if (tunnelId !== connector.tunnelId) return refuse('target_mismatch');
                const operationId = job.actionOperationId;
                if (!operationId) return refuse('operation_unavailable');
                const setup = host.captureNativeSetup?.();
                if (!setup) return refuse('admin_access_unavailable');
                const desired = await setup.readDesired();
                if (desired.status !== 'ready') return refuse('required_fact_unavailable', { requiredFact: 'machineSetupDesired' });
                const assertCurrent = async () => { signal.throwIfAborted(); };
                const grant: MachineConnectorSecretMaterializationRequest = {
                    expectedCredential: { kind: 'cloudflareTunnel', tunnelId },
                    credentials: host.installedCredentials ?? host.credentials, serverId: job.input.serverId,
                    serverHttpBaseUrl: host.serverHttpBaseUrl, hostMachineId: host.machineId,
                    hostInstallationId: identity.installationId, signal, assertCurrent,
                    deploymentChild: job,
                    context: { ...context, operationAcceptance: { operationId } },
                    subject: { v: 1, kind: 'connectorToken', machineId: job.machineId,
                        installationId: job.installationId, provider: { kind: 'builtin', id: 'cloudflareNamed' },
                        connectorId: connector.tunnelId },
                };
                if (remove) {
                    const removed = await removeNativeCloudflareConnector(connector, { run: acquired.run, signal });
                    notifyInstalledInfrastructureDeclarationChanged(host.machineId);
                    if (removed.status !== 'removed') return refuse(removed.reason, 'details' in removed ? removed.details : undefined);
                }
                let applied: MachineSetupApplyResultV1 | undefined;
                const elevated = await runElevatedMachineSetupIntent({ machineId: host.machineId,
                    operationId, signal,
                    basis: { kind: 'setup', machineId: host.machineId, desiredRevision: desired.policy.revision },
                    steps: remove ? createCloudflareConnectorRemovalSteps(connector) : createCloudflareConnectorSetupSteps(connector),
                    onSetupApplied(result) { applied = result; },
                }, { ...setup.elevation, installationId: identity.installationId,
                    ...resolveMachineEffectCli(), verifyCurrent: async () => !signal.aborted,
                    connectorSecretGrant: grant });
                if (elevated.outcome !== 'applied') return refuse('reasonCode' in elevated ? elevated.reasonCode : elevated.outcome, {
                    ...('preauthorizationIssue' in elevated && elevated.preauthorizationIssue
                        ? { preauthorizationIssue: elevated.preauthorizationIssue } : {}),
                    ...('failure' in elevated && elevated.failure ? { failure: elevated.failure,
                        ...(elevated.failure.remedy ? { remedy: elevated.failure.remedy } : {}) } : {}),
                });
                if (!applied) return refuse('outcome_unknown');
                if (!remove) {
                    const ready = await ensureNativeCloudflareConnector(connector, { run: acquired.run, signal, setupResult: applied });
                    notifyInstalledInfrastructureDeclarationChanged(host.machineId);
                    if (ready.status !== 'ready') return refuse('reason' in ready ? ready.reason : 'native_effect_failed',
                        'details' in ready ? ready.details : undefined);
                }
            };
            if (job.actionId === 'deployments.domains.verify') {
                if (connector) {
                    const ready = await observeNativeCloudflareConnector(connector, { run: acquired.run, signal });
                    if (ready.status !== 'ready') return failure(job, 'reason' in ready ? ready.reason : 'native_effect_failed',
                        'details' in ready ? ready.details : undefined);
                }
                const networkExposure = await native.readExposure({ placement: job.capture.placement,
                    route: routeIdentity, caddy: topology.caddy, signal });
                if (job.projection === 'certificateRenewal') {
                    const { caddy } = topology;
                    const endpoint = caddy.servers.find(server => server.serverId === job.capture.placement.nativeServer)?.endpoints[0];
                    const { readRecentLogs } = acquired;
                    if (networkExposure.kind !== 'ready' || !endpoint || !readRecentLogs || publicTls.kind !== 'managed') {
                        return { kind: 'unknown' as const };
                    }
                    return await readNativeCaddyCertificateRenewal({ hostname: domain.hostname, endpoint, signal,
                        readLogs: () => readRecentLogs(caddy.containerId) });
                }
                if (networkExposure.kind !== 'ready') return failure(job, networkExposure.reason,
                    networkExposure.details ?? { requiredFact: networkExposure.requiredFact, remedy: networkExposure.remedy },
                    networkExposure.failureCause);
                if (job.observeTopology) return topology;
                return await signServingObservation({ capture: job.capture, state: 'active', networkExposure });
            }
            if (!job.capture.desired) {
                // The parent already selected last-consumer retirement. With no
                // private operand, retain the connector shared by other Domains.
                const removal = await machineNativeEffectAdmission.run({ operation: {
                    operationId: job.actionOperationId!, kind: job.actionId, signal },
                    keys: [{ kind: 'dockerEngine', dockerEndpoint: acquired.docker.engineId }] }, nativeContext =>
                    machineNativeEffectAdmission.runStage(nativeContext, async () => {
                        await settleConnector(true);
                        return native.remove({ placement: job.capture.placement, route: routeIdentity, signal });
                    }));
                if (removal.kind !== 'removed') return failure(job, 'reason' in removal ? removal.reason : 'native_route_unavailable',
                    'details' in removal ? removal.details : undefined, 'failureCause' in removal ? removal.failureCause : undefined);
                const removed = signObservation({ capture: job.capture, state: 'removed', removal });
                const code = job.firewallSettledLater ? undefined : await withdrawFirewallPermitForHost({
                    captureNativeSetup: host.captureNativeSetup, machineId: host.machineId, installationId: identity.installationId,
                    operationId: job.actionOperationId!, actionId: job.actionId, signal, runNative: acquired.run,
                    isNeeded: async () => (await observeNativeCaddyIdlePorts({}, { run: acquired.run, signal })).size > 0 });
                return code ? { ...removed, nativeCleanupWarnings: [{ machineId: host.machineId, code }] } : removed;
            }
            const { environmentContent, plainContent } = acquired;
            if (!environmentContent) return refuse('target_mismatch');
            if (environmentContent.ingress?.kind === 'cloudflareTunnel' && !connector) return refuse('required_fact_unavailable',
                { requiredFact: 'cloudflareConnector' });
            let route: CaddyDomainRouteInput;
            let routeState: 'active' | 'warning' = 'active';
            const ingress = environmentContent.ingress;
            if (ingress?.kind === 'edgeCaddy' && ingress.edgeMachineId === host.machineId && job.capture.listener === 'public') {
                const selected = selectEdgeCaddyDomainRoute({ ingress, domainId: job.input.domainId, domain,
                    edge: { machineId: host.machineId, caddy: topology.caddy, privateNetworks: topology.privateNetworks }, members,
                    ...(basicAuth ? { basicAuth } : {}), publicTls });
                if (selected.status !== 'ready') return refuse(selected.reason, 'details' in selected ? selected.details : undefined);
                route = selected.route;
            } else if (domain.target.kind === 'telemetry') {
                const bridge = topology.telemetryBridge;
                const app = topology.telemetryApp;
                const names = topology.replicas.map(replica => replica.containerName);
                let upstreams: CaddyDomainRouteInput['upstreams'];
                if (app) {
                    const first = names[0];
                    if (!first) return serviceUnavailable(job, 'route_upstreams');
                    upstreams = { kind: 'replicas', containerNames: [first, ...names.slice(1)], containerPort: app.port };
                } else {
                    if (!bridge) return serviceUnavailable(job, 'route_upstreams');
                    upstreams = { kind: 'privateOrigins', endpoints: [`${bridge.host}:${bridge.port}`] };
                }
                const selected = selectPrivateCaddyOriginNetwork({ observerNetworks: topology.privateNetworks, members });
                route = { ...routeIdentity, upstreams,
                    ...(bridge ? { telemetryBridgeNetworkId: bridge.networkId } : {}),
                    telemetryPrivateHosts: topology.caddy.privateOrigins?.map(origin => new URL(`http://${origin.endpoint}`).hostname),
                    privateSourceRanges: selected.status === 'ready' ? selected.sourceRanges : [] };
            } else {
                const selected = selectPrivateCaddyOriginNetwork({ observerNetworks: topology.privateNetworks, members });
                if (selected.status !== 'ready' && members.filter(member => member.state === 'active').length > 1) routeState = 'warning';
                const peers = selected.status === 'ready' ? selected.origins.filter(origin => origin.machineId !== host.machineId).flatMap(origin => origin.endpoints) : [];
                const names = topology.replicas.map(replica => replica.containerName);
                if (!names[0]) return serviceUnavailable(job, 'route_upstreams');
                route = { domainId: job.input.domainId, domain, listener: job.capture.listener,
                    upstreams: { kind: 'replicas', containerNames: [names[0], ...names.slice(1)] },
                    privateSourceRanges: selected.status === 'ready' ? selected.sourceRanges : [],
                    ...(peers.length ? { peerOrigins: peers } : {}), ...(basicAuth ? { basicAuth } : {}),
                    ...(job.capture.listener === 'public' ? { publicTls } : {}) };
            }
            const request = { placement: job.capture.placement, route, signal };
            const effect = async () => {
                const readCredential = async (role: Extract<EnvironmentSecretBindingV1, { purpose: 'domainCredential' }>['role']) => {
                    const use = environmentContent.bindings.find((binding): binding is Extract<EnvironmentSecretBindingV1, { purpose: 'domainCredential' }> =>
                        binding.purpose === 'domainCredential' && binding.domainId === job.input.domainId && binding.role === role);
                    if (!use) return refuse('secret_missing');
                    const admission = await readEnvironmentDomainSecretLaunchAdmissionForHost({
                        credentials: host.installedCredentials ?? host.credentials, serverId: host.serverId,
                        serverHttpBaseUrl: host.serverHttpBaseUrl, machineId: host.machineId, installationId: identity.installationId,
                        environmentId: job.input.environmentId, environment: { content: environmentContent, ...(plainContent ? { plainContent } : {}) }, targetLinkId: job.capture.placement.targetLinkId,
                        context, signal, materialization: { kind: 'domain', domainId: job.input.domainId,
                            expectedDomainRevision: job.expectedDomainRevision, actionOperationId: job.actionOperationId!, capture: job.capture, use } });
                    let seed: Uint8Array | undefined;
                    let material: Awaited<ReturnType<typeof prepareEnvironmentSecretBindingsForLaunch>> | undefined;
                    try {
                        seed = await readOrCreateInstallationXWingSeed(identity);
                        material = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: job.input.environmentId,
                            machineId: host.machineId, installationId: identity.installationId, installationXWingSeed: seed,
                            use, bindings: environmentContent.bindings, grants: admission.grants, requiredGrantAnchor: admission.requiredGrantAnchor,
                            assertCurrent: admission.assertCurrent });
                        return material.operationalValues.get(environmentSecretBindingIdentityV1(use)) ?? refuse('secret_missing');
                    } finally { seed?.fill(0); material?.dispose(); await admission.release?.(); }
                };
                if (domain.basicAuth) {
                    const password = await readCredential('basicAuth');
                    const hashed = await hashNativeCaddyPassword({ containerId: topology.caddy.containerId, password }, { run: acquired.run, signal });
                    if (hashed.status !== 'ready') return refuse(hashed.reason);
                    route.basicAuth = [{ username: domain.basicAuth.username, bcryptHash: hashed.bcryptHash }];
                }
                if (job.capture.listener === 'public' && domain.tls?.kind === 'custom') {
                    const certificatePem = await readCredential('certificateChain');
                    const privateKeyPem = await readCredential('privateKey');
                    route.publicTls = { kind: 'custom', certificatePem, privateKeyPem };
                }
                const connected = await connectNativeCaddyNetworks({ containerId: topology.caddy.containerId,
                    observedNetworkNames: topology.caddy.networkNames,
                    networkNames: [...new Set(topology.replicas.flatMap(replica => replica.networkNames))] }, { run: acquired.run, signal });
                if (connected.status !== 'ready') return refuse(connected.reason, connected.details);
                const activated = await native.activate({ ...request, captureExposure: topology.caddy });
                if (activated.kind === 'active') await settleConnector(false);
                return activated;
            };
            const result = await machineNativeEffectAdmission.run({ operation: { operationId: job.actionOperationId!, kind: job.actionId, signal },
                    keys: [{ kind: 'dockerEngine', dockerEndpoint: acquired.docker.engineId }] }, native => machineNativeEffectAdmission.runStage(native, effect));
            if (result.kind !== 'active') return failure(job, 'reason' in result ? result.reason : 'native_route_unavailable',
                'details' in result ? result.details : undefined, 'failureCause' in result ? result.failureCause : undefined);
            const observation: DeploymentDomainObservationBodyV1 = { capture: job.capture,
                state: routeState,
                ...(result.networkExposure ? { networkExposure: result.networkExposure } : {}),
                // Materialization owns localOrigin: redirects and edge-to-origin
                // proxies do not configure local replicas, even if discovered.
                ...(result.networkExposure?.kind === 'ready' ? { routedReplicas:
                    result.networkExposure.localOrigin && route.upstreams.kind === 'replicas'
                        ? route.upstreams.containerNames.map(containerName => ({ containerName })) : [] } : {}) };
            return await signServingObservation(observation);
        } finally { await acquired.release(); }
    }
    return async (job: DomainJob, context: ActionExecutorContext) => {
        try { return job.kind === 'domainDns' ? await preview(job, context)
            : job.kind === 'domainDiscover' ? await discover(job, context)
                : job.kind === 'domainReview' ? await review(job, context) : await execute(job, context); }
        catch (error) {
            const projected = projectDeploymentException(error, { signal: context.signal, phase: 'deployment.domain.native_execution' });
            if (projected.errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED) return projected;
            const failureCause = error instanceof Error && 'failureCause' in error && error.failureCause !== undefined
                ? readActionFailureCauseV1(error.failureCause) : undefined;
            return { ...failure(job, projected.errorCode,
                (error instanceof Error && 'details' in error ? error.details : undefined) ?? projected.details,
                failureCause ?? projected.failureCause), error: projected.error,
                ...(typeof projected.effectAttempted === 'boolean' ? { effectAttempted: projected.effectAttempted } : {}) }; }
    };
}
