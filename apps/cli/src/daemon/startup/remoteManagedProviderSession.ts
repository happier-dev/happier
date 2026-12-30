import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { ProviderRuntimeBindingBasisV1 } from '@happier-dev/protocol';
import { createProviderManagedRuntimeBindingFingerprintV1 } from '@happier-dev/protocol/providers/contributions';
import { assessProviderEndpoint } from '@happier-dev/protocol/providers/safety/url';
import type { RunnerManagedProviderCustodyScopeV1 } from '@/agent/runtime/session/process/runnerManagedServicesCustody';
import type { ResolvedExecutablePluginRuntimeRegistry, RetainedManagedProviderRuntimeInvocationScope } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { CapturedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import type { AccountConnectionProviderBrokerAccess, OpenAccountConnectionProviderBrokerAccess } from '@/providers/broker/accountConnectionClient';
import type { TrackedSession } from '@/daemon/types';
import { logger } from '@/ui/logger';
import { isRemoteProviderGatewayPlacement } from '@/providers/managed/gatewayPlacement';
import { materializeRunnerManagedProviderAgentBinding } from '../agentRuntime/materializeRunnerManagedProviderAgentBinding';
import { createManagedProviderAuthorityError } from '../agentRuntime/managedProviderAuthorityError';

/** The existing runner bridge consumes one projection for either placement.
 * Remote placement attests the source locally, but never acquires a worker
 * managed-service or request-auth claim. Only the admitted hub owns those. */
export async function createRemoteManagedProviderSessionProjection<TLaunchAuthority>(input: Readonly<{
  sessionId: string;
  machineId: string;
  basis: ProviderRuntimeBindingBasisV1;
  metadata: NonNullable<NonNullable<TrackedSession['spawnOptions']>['providerBindingMetadataV1']>;
  hardRevocationRevision: number;
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'prepareManagedProviderSessionBootstrap'>;
  retainedScope?: RetainedManagedProviderRuntimeInvocationScope;
  signal: AbortSignal;
  isBootstrapCurrent(): boolean;
  revalidateAdmission(scope: RunnerManagedProviderCustodyScopeV1): Promise<boolean>;
  isCurrent(scope: RunnerManagedProviderCustodyScopeV1): Promise<boolean>;
  openBroker?: OpenAccountConnectionProviderBrokerAccess;
  installConsumerCleanup(cleanup: () => Promise<void>): void;
  cleanup(): Promise<void>;
  readSupervisionLaunchAuthority(serverId: string): TLaunchAuthority | null;
  capturedAgentProviderBinding: CapturedAgentProviderBindingAdapter | null;
  isCapturedAgentRegistrationCurrent(): boolean;
}>) {
  const { basis, signal } = input;
  const deployment = basis.deployment;
  if (deployment.kind !== 'managedLocal') throw createManagedProviderAuthorityError('peer_projection', 'deployment');
  if (deployment.managedRuntime.sharing !== 'connectionMachine') throw createManagedProviderAuthorityError('peer_projection', 'sharing');
  if (!isRemoteProviderGatewayPlacement(deployment.gatewayPlacement, input.machineId)) {
    throw createManagedProviderAuthorityError('peer_projection', 'placement');
  }
  const { openBroker } = input;
  if (!openBroker) throw createManagedProviderAuthorityError('peer_projection', 'broker_owner');
  if (!input.registry.prepareManagedProviderSessionBootstrap) throw createManagedProviderAuthorityError('peer_projection', 'bootstrap_owner');
  const targetMachineId = deployment.gatewayPlacement.machineId;
  const bootstrap = await input.registry.prepareManagedProviderSessionBootstrap({
    sessionId: input.sessionId, runtimeBindingBasis: basis,
    ...(input.retainedScope ? { retainedScope: input.retainedScope } : {}),
    signal, isCurrent: input.isBootstrapCurrent,
  });
  if (!bootstrap) {
    throw input.retainedScope ? createManagedProviderAuthorityError('retained_reauthorization')
      : createManagedProviderAuthorityError('peer_projection', 'bootstrap_refused');
  }
  const scope: RunnerManagedProviderCustodyScopeV1 = Object.freeze({
    v: 1, sessionId: input.sessionId, runtimeBindingBasis: basis,
    pluginId: bootstrap.identity.pluginId, providerLocalId: bootstrap.identity.localId,
    occurrenceId: bootstrap.occurrenceId, sourceCustody: bootstrap.sourceCustody,
    manifestAuthority: bootstrap.manifestAuthority, operationClaimId: bootstrap.operationClaimId,
  });
  const isCurrent = async () => !signal.aborted && await input.isCurrent(scope);
  let opened: AccountConnectionProviderBrokerAccess | null = null;
  let startPromise: Promise<void> | null = null;
  input.installConsumerCleanup(async () => { await opened?.cleanup(); });
  const cleanupAfterRefusal = async () => {
    try {
      await input.cleanup();
    } catch {
      try {
        logger.warnLocalFile(JSON.stringify({ kind: 'runner_plugin_services_cleanup_failed',
          stage: 'managed_provider', resource: 'peer_consumer' }));
      } catch { /* Diagnostics must preserve the deciding refusal. */ }
    }
  };
  const start = () => {
    startPromise ??= (async () => {
      if (!await input.revalidateAdmission(scope)) {
        throw input.retainedScope ? createManagedProviderAuthorityError('retained_reauthorization')
          : createManagedProviderAuthorityError('peer_projection', 'admission_currentness');
      }
      opened = await openBroker({ connectionId: basis.connectionId, targetMachineId,
        expectedConnectionSecurityFingerprint: basis.credentialAuthorization.connectionSecurityFingerprint,
        expectedManagedRuntimeBindingFingerprint: createProviderManagedRuntimeBindingFingerprintV1({
          implementationIdentity: deployment.implementationIdentity,
          managedRuntime: deployment.managedRuntime, purposeBindings: deployment.purposeBindings }),
        consumer: { kind: 'session', sessionId: input.sessionId },
        application: { implementationIdentity: deployment.implementationIdentity, agentTargetKey: basis.agentTargetKey,
          endpointTemplateId: basis.endpoint.endpointTemplateId, protocol: basis.endpoint.protocol }, signal });
    })();
    return startPromise;
  };
  const readSharedGatewayAccess = async (requestSignal?: AbortSignal) => {
    requestSignal?.throwIfAborted();
    await start();
    if (!opened || !opened.isCurrent() || !await isCurrent()) {
      await cleanupAfterRefusal();
      throw createManagedProviderAuthorityError('peer_projection', 'consumer_currentness');
    }
    let access: Awaited<ReturnType<typeof opened.readHttpBinding>>;
    try { access = await opened.readHttpBinding(); }
    catch (error) { await cleanupAfterRefusal(); throw error; }
    requestSignal?.throwIfAborted();
    return access;
  };
  return Object.freeze({
    bootstrap: Object.freeze({ v: 1 as const, custody: 'daemonShared' as const, scope, requestAuth: null,
      providerPluginHardRevocationRevisionAtAdmission: input.hardRevocationRevision, sessionBindingMetadata: input.metadata }),
    connectedAccounts: null, readSupervisionLaunchAuthority: input.readSupervisionLaunchAuthority, start, readSharedGatewayAccess,
    async materializeAgentBinding({ endpointUrl, credentialPlaceholder }: Readonly<{ endpointUrl: string; credentialPlaceholder: string | null }>) {
      const access = await readSharedGatewayAccess();
      let endpoint: ReturnType<typeof assessProviderEndpoint>;
      try { endpoint = assessProviderEndpoint(endpointUrl); }
      catch {
        await cleanupAfterRefusal();
        throw new PluginError({ code: 'plugin_services_managed_provider_materialization_authority_changed',
          message: 'Remote managed gateway endpoint is invalid' });
      }
      const transport = basis.runtimeCredentialTransport;
      if (!input.capturedAgentProviderBinding || !input.metadata.model
        || (credentialPlaceholder === null) !== (transport === null) || endpoint.locality !== 'loopback'
        || new URL(endpoint.normalizedUrl).hostname !== '127.0.0.1'
        || new URL(endpoint.normalizedUrl).protocol !== 'http:'
        || new URL(endpoint.normalizedUrl).pathname !== new URL(access.endpointUrl).pathname) {
        await cleanupAfterRefusal();
        throw new PluginError({ code: 'plugin_services_managed_provider_materialization_authority_changed',
          message: 'Remote managed gateway materialization is unavailable' });
      }
      return await materializeRunnerManagedProviderAgentBinding({
        capturedAgentBinding: input.capturedAgentProviderBinding,
        isCapturedAgentRegistrationCurrent: input.isCapturedAgentRegistrationCurrent,
        isManagedProviderCurrent: isCurrent, cleanup: cleanupAfterRefusal,
        runtimeBindingBasis: basis, model: input.metadata.model, endpointUrl: endpoint.normalizedUrl,
        modelSettings: input.metadata.modelSettings,
        compatibilityFingerprint: input.metadata.compatibilityFingerprint,
        credential: transport && credentialPlaceholder !== null
          ? { kind: 'apiKey', transport, value: credentialPlaceholder }
          : { kind: 'none' },
      });
    },
    isCurrent,
  });
}
