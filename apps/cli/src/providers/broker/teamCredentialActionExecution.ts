import type { ProviderBrokerActionExecuteRequestV3, SignedProviderBrokerActionRouteGrantV3 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { readManagedBootstrapSshPublicKey } from '@happier-dev/cli-common/machines/managed';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { readMachineProvisionerActionRolesV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/composition/executableTypes';
import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { ProviderBrokerApplicationFailureError } from './providerBrokerApplicationFailure';
import { pickSharedPoolAccount, type AdmittedTeamCredentialSource } from './teamCredentialShareAdmission';
import type { createTeamCredentialDeploymentSourceHandoff } from './teamCredentialDeploymentSourceHandoff';

export type TeamCredentialBrokerActionRuntime = Pick<ResolvedExecutablePluginRuntimeRegistry,
  'contributes' | 'targetActionInvocations'
  | 'activateContributionsOnDemand'>;

/** Runs only after the carrier has verified the signed Home admission. */
export function createTeamCredentialBrokerActionExecutor(dependencies: Readonly<{
  withRuntime<T>(read: (runtime: TeamCredentialBrokerActionRuntime) => Promise<T>,
    request: Readonly<{ action: NonNullable<ReturnType<typeof parseQualifiedPluginActionId>>; signal: AbortSignal }>): Promise<T>;
  purposeBindings: Pick<ConnectedAccountPurposeBindingOwner, 'resolveBindingIntentSelection' | 'activatePurposeBindings'>;
  deploymentSourceHandoff?: ReturnType<typeof createTeamCredentialDeploymentSourceHandoff>;
}>) {
  return async (request: Readonly<ProviderBrokerActionExecuteRequestV3 & {
    authority: SignedProviderBrokerActionRouteGrantV3;
    source: AdmittedTeamCredentialSource<SignedProviderBrokerActionRouteGrantV3['payload']['source']>;
    signal: AbortSignal;
  }>): Promise<ActionExecuteResult> => {
    request.signal.throwIfAborted();
    const grant = request.authority.payload;
    const action = parseQualifiedPluginActionId(grant.consumer.actionId);
    const source = request.source.binding;
    if (!action || source.kind === 'provider_connection' || source.kind === 'saved_secret') {
      throw new ProviderBrokerApplicationFailureError({ ok: false, reasonCode: 'resource_unavailable' });
    }
    return await dependencies.withRuntime(async runtime => {
      const declaration = runtime.contributes.pluginDeclarations?.find(entry => entry.pluginId === action.pluginId);
      const contribution = readResolvedActionContribution(runtime.contributes, action);
      const digest = declaration ? computePluginManifestDigestV2(declaration.manifest) : null;
      if (!declaration || !contribution || declaration.manifest.version !== grant.consumer.pluginVersion
        || declaration.manifest.version !== grant.declaration.version || digest !== grant.declaration.manifestDigestSha256) {
        throw new ProviderBrokerApplicationFailureError({ ok: false, reasonCode: 'resource_changed' });
      }
      const { guestHostPrivateKey } = request;
      if (guestHostPrivateKey !== undefined) {
        const refused = () => new ProviderBrokerApplicationFailureError({ ok: false, reasonCode: 'resource_forbidden' });
        if (!isJsonObject(request.input) || typeof request.input.guestHostPublicKey !== 'string'
          || !declaration.manifest.contributes.machineProvisioners?.some(provisioner =>
            readMachineProvisionerActionRolesV1(provisioner).some(role => role.role === 'acquire' && role.action === action.localId))) {
          throw refused();
        }
        let publicKey: string;
        try { publicKey = readManagedBootstrapSshPublicKey(guestHostPrivateKey); }
        catch { throw refused(); }
        if (publicKey !== request.input.guestHostPublicKey) throw refused();
      }
      await runtime.activateContributionsOnDemand([{ pluginId: action.pluginId, family: 'actions', localId: action.localId }]);
      const service = source.target.kind === 'account' ? source.target.account.service : source.target.service;
      const chosen = await dependencies.purposeBindings.resolveBindingIntentSelection({
        purpose: grant.consumer.purpose, target: source.target, serviceRefs: [service], signal: request.signal,
        pickPoolAccount: pickSharedPoolAccount(request.source),
      });
      if (source.kind === 'connected_pool'
        && chosen.resolved.observation?.group?.incarnation !== source.poolIncarnation) {
        throw new ProviderBrokerApplicationFailureError({ ok: false, reasonCode: 'resource_unavailable' });
      }
      request.source.requireAccount(chosen.resolved.account);
      // The Action gets the one account chosen for this call, not the rest of its pool.
      const selection = source.target.kind === 'account' ? chosen
        : await dependencies.purposeBindings.resolveBindingIntentSelection({
            purpose: grant.consumer.purpose, target: { kind: 'account', account: chosen.resolved.account },
            serviceRefs: [service], signal: request.signal,
          });
      request.signal.throwIfAborted();
      const lease = dependencies.purposeBindings.activatePurposeBindings({
        subject: { kind: 'operation', operationId: grant.consumer.operationId, consumer: action,
          isCurrent: () => !request.signal.aborted },
        purposes: [grant.consumer.purpose], bindings: [selection.binding], bindingSelections: [selection],
      });
      try {
        const deploymentSource = dependencies.deploymentSourceHandoff?.take(request.authority);
        // Home has admitted this exact finite Action. The existing opaque
        // child proof spends that admission without minting another root.
        const context = { surface: 'plugin' as const, authority: 'account_automation' as const,
          signal: request.signal, runtimeAccountId: grant.initiator.accountId,
          actionRequestId: grant.consumer.operationId };
        const approvalContext = { ...context, hostReviewedChild: createHostReviewedChildPortV1({
          actionId: ACTION_INVOKE_ACTION_ID_V1, input: { action, input: request.input }, context, reviewAdmitted: true,
        }) };
        const result = await runtime.targetActionInvocations.invoke({ ...action, input: request.input,
          surface: 'plugin', invocationSurface: 'plugin', invocationAuthority: 'account_automation',
          approvalContext, requestId: grant.consumer.operationId,
          exactPurposeBindingSubjectId: lease.subjectId,
          ...(guestHostPrivateKey === undefined ? {} : { managedBootstrapCredential: {
            role: 'acquire' as const, readGuestHostCredential: async () => new TextEncoder().encode(guestHostPrivateKey),
            isCurrent: () => !request.signal.aborted,
          } }),
          brokeredGrant: { teamId: grant.teamId, resourceId: grant.resourceId, purpose: grant.consumer.purpose, source: grant.source,
            ...(deploymentSource ? { deploymentSource: deploymentSource.source } : {}) },
          ...(deploymentSource ? {
            execInvocationSignal: deploymentSource.execInvocationSignal,
            execOutputObserver: deploymentSource.execOutputObserver,
          } : {}),
          signal: request.signal,
        });
        if (result.status === 'executed') return { ok: true, result: result.value ?? null };
        if (result.status === 'deferred') return { ok: true, result: {
          kind: 'approval_request_created', artifactId: result.artifactId, actionId: grant.consumer.actionId,
        } };
        return projectContributedActionFailure({ errorCode: result.code, error: result.message,
          ...(result.retryable === undefined ? {} : { retryable: result.retryable }),
          ...(result.data === undefined ? {} : { data: result.data }),
          ...(result.actionHandlerInvocation === undefined ? {} : { actionHandlerInvocation: result.actionHandlerInvocation }),
        });
      } finally { lease.dispose(); }
    }, { action, signal: request.signal });
  };
}
