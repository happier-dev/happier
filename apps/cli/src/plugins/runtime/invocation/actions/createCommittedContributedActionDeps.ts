import { resolveRetainedMachineProvisioner } from '@happier-dev/cli-common/machines/managed/provisioners';
import { createExternalActionRequesterServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { fingerprintPluginAccountActionConfirmation } from '@happier-dev/protocol/plugins/actions/invocation';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { admitAccountActionInvokeConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { readPluginActionApprovalScopeSubjectKindV1 } from '@happier-dev/protocol/plugins/actions/approvalScope';
import type { PluginAutomationSubjectKindDeclarationV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { ActionDefinitionV1Schema, projectContributedActionCatalogText } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ActionDefinitionV1 } from '@happier-dev/protocol';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { projectActionAutomationChoices } from '@happier-dev/protocol/actions/actionCatalog';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { readHostReviewedChildOperationV1, readHostReviewedChildRootV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { inputTypeResourceReference } from '@happier-dev/protocol/inputs/runtime';
import { PluginActionExecutionV2Schema, resolvePluginActionExecutionPlacementV2 } from '@happier-dev/protocol/plugins/actions/v2';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { toActionDefinition } from '@/plugins/projection/registry/normalize/registry';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginInvocationCaller } from '@happier-dev/plugin-sdk';
import { ManagedServiceNativeLogResultV1Schema } from '@happier-dev/protocol/local/services/nativeLogsV1';

import type { ResolvedActionContribution, ResolvedActionDefinition } from '@/plugins/projection/registry/types';
import { readResolvedActionContribution, resolveActionContribution } from '@/plugins/projection/registry/actions';
import type { TargetActionCurrentIntentRequest, TargetActionCurrentIntentResult } from '../actionExecutor';
import {
  acquireAuthoritativePluginRuntimeRegistryLease,
  acquireExecutableAuthoritativePluginRuntimeRegistryLease,
  tryAcquireAuthoritativePluginRuntimeRegistryLease,
} from '@/plugins/runtime/reload/runtimeLease';
import type { PluginActionSurface } from '@/plugins/runtime/types';
import type { PluginExternalActionContext } from '../services/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '../../resolveExecutablePluginRuntimeRegistry';
import type { HostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { captureConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import { logExternalActionCurrentIntentMismatch } from '@/daemon/externalActions/externalActionPhase';
import { readMachineProvisionerActionRolesV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { ManagedProviderOperationAuthority, ManagedProviderOperationAuthorityActivation } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import type { AdmittedManagedProviderOperationExecutionRequest } from './managedProviderCustody';
import { projectContributedActionFailure } from './contributedActionFailure';
import { withActionAutomationNoticesV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectAutomationInvocationCaller } from '@/daemon/workflows/workflowActionAdmission';
import { projectPluginInvocationCaller } from '../services/actionCaller';
import { logger } from '@/ui/logger';

const admittedProjectedActionDefinitions = new WeakSet<ActionDefinitionV1>();

function projectDefinition(definition: ResolvedActionDefinition, identity: NonNullable<ResolvedActionContribution['identity']>,
  subjectKinds: readonly PluginAutomationSubjectKindDeclarationV1[],
  authored?: ResolvedActionContribution['localizedPresentation']): ActionDefinitionV1 {
  const kind = readPluginActionApprovalScopeSubjectKindV1({ declaration: definition.approvalScope, pluginId: identity.pluginId, subjectKinds });
  const execution = PluginActionExecutionV2Schema.safeParse(definition.execution);
  const localizedApprovalText = authored ? projectContributedActionCatalogText(authored) : undefined;
  const projected = {
    kindVersion: definition.kindVersion,
    id: formatQualifiedPluginActionId(identity),
    title: definition.title,
    description: definition.description,
    ...(localizedApprovalText ? { localizedApprovalText } : {}),
    ...(definition.confirmVerb === undefined ? {} : { confirmVerb: definition.confirmVerb }),
    ...(definition.confirmation === undefined ? {} : { confirmation: definition.confirmation }),
    safety: definition.safety,
    placements: definition.placements,
    slash: definition.slash,
    bindings: definition.bindings,
    examples: definition.examples,
    surfaces: definition.surfaces,
    inputHints: definition.inputHints,
    ...(definition.secretInputPaths === undefined ? {} : { secretInputPaths: definition.secretInputPaths }),
    // The legacy discovery catalog describes canonical JSON values and requires
    // a schema. Keep its unconstrained descriptor here, not in the author ABI.
    inputSchema: definition.inputSchema ?? {},
    ...(definition.contextualDefaults === undefined ? {} : { contextualDefaults: definition.contextualDefaults }),
    ...(definition.sessionTarget === undefined ? {} : { sessionTarget: definition.sessionTarget }),
    ...(definition.approval === undefined ? {} : { approval: definition.approval }),
    ...(definition.approvalScope === undefined ? {} : { approvalScope: definition.approvalScope }),
    ...(kind.ok && kind.subjectKind?.kind === 'plugin' ? { subjectKindDefinition: kind.subjectKind.definition } : {}),
    ...(definition.toolExposure === undefined ? {} : { toolExposure: definition.toolExposure }),
    ...(definition.outputSchema === undefined ? {} : { outputSchema: definition.outputSchema }),
    ...(definition.execution === undefined ? {} : { execution: definition.execution }),
    ...(execution.success ? { executionPlacement: resolvePluginActionExecutionPlacementV2(execution.data) } : {}),
    ...(definition.sideEffectClass === undefined ? {} : { sideEffectClass: definition.sideEffectClass }),
    ...(definition.changesAccount === undefined ? {} : { changesAccount: definition.changesAccount }),
    ...(definition.readsAccountContent === undefined ? {} : { readsAccountContent: definition.readsAccountContent }),
    ...(definition.returnsContent === undefined ? {} : { returnsContent: definition.returnsContent }),
    ...(definition.operation === undefined ? {} : { operation: definition.operation }),
  } satisfies ActionDefinitionV1;
  const result = Object.freeze({ ...projected, automation: projectActionAutomationChoices(projected) });
  admittedProjectedActionDefinitions.add(result);
  return result;
}

/** Projects an exact daemon declaration from the effective Account catalog without mounting a handler. */
export function projectDaemonContributedActionDefinition(
  manifest: PluginPortableReleaseManifestV1,
  declaration: PluginPortableReleaseManifestV1['contributes']['actions'][number],
): ActionDefinitionV1 {
  const identity = { pluginId: manifest.id, localId: declaration.id };
  return projectDefinition(toActionDefinition(declaration), identity,
    manifest.contributes.subjectKinds.map(definition => ({ pluginId: manifest.id, definition })), declaration);
}

export function readContributedActionInvocationSurface(surface: string | null | undefined): PluginActionSurface | null {
  switch (surface) {
    // RPC is the host transport for native Actions (including Files reads),
    // not a plugin invocation surface. Preserve its API origin at this boundary.
    case 'rpc': return 'api';
    case 'api': case 'cli': case 'mcp': case 'agent': case 'ui': case 'voice': case 'plugin': return surface;
    default: return null;
  }
}

function projectExternalActionContext(
  context: Parameters<NonNullable<ActionExecutorDeps['invokeContributedAction']>>[0]['context'],
  allowMissingApprovalSigner: boolean,
): PluginExternalActionContext | null {
  const authorization = context.externalActionExecutionAuthorization;
  const credential = context.externalActionCredential;
  const signer = context.signExternalActionApprovalInput;
  const serverId = context.serverId;
  const serverIdentityId = context.serverIdentityId;
  const actionRequestId = context.actionRequestId;
  // Raw bearer external Actions intentionally retain their existing behavior:
  // the authenticated credential selects Account authority, but it does not
  // manufacture the stronger Home-signed plugin context used by protected
  // requests and deferred replay. Only an actual execution authorization opts
  // into that context and therefore requires the complete bound tuple below.
  if (!authorization) return null;
  // Session placement can clear the inherited routing target. The signed
  // approval still belongs to the target in its admitted Home binding.
  const target = context.externalActionTarget ?? authorization.binding.target;
  if (
    (context.authority !== 'account_automation' && context.authority !== 'present_user')
    || ('grant' in authorization.binding && !credential)
    || (!signer && !allowMissingApprovalSigner)
    || typeof serverId !== 'string'
    || typeof serverIdentityId !== 'string'
    || typeof actionRequestId !== 'string'
  ) {
    return null;
  }
  return Object.freeze({
    authority: context.authority,
    serverId,
    serverIdentityId,
    actionRequestId,
    ...(credential ? { externalActionCredential: credential } : {}),
    externalActionExecutionAuthorization: authorization,
    externalActionTarget: target,
    ...(context.prepareNestedApprovalKeyEvidence
      ? { prepareNestedApprovalKeyEvidence: context.prepareNestedApprovalKeyEvidence } : {}),
    ...(signer ? { signExternalActionApprovalInput: signer } : {}),
    ...(context.mountedSelectedActionInput?.prepareResourceWatch
      ? { prepareSelectedResourceWatch: context.mountedSelectedActionInput.prepareResourceWatch } : {}),
  });
}

export function createCommittedContributedActionInvoker(input: Readonly<{
  /** Private host fact; standalone invocation custody never implies daemon custody. */
  daemonHoldsApprovalWaiter?: true;
  /** Constraints already admitted by a containing SDK call, across execution realms. */
  inheritedInvocation?: Pick<Parameters<typeof import('./executeContributedAction').executeContributedAction>[0],
    'requiredDangerLevel' | 'requiredReadOnly' | 'resourceSessionId' | 'readObservation' | 'inheritedTargetedOperation' | 'presentUserIntent' | 'callerApprovedBy'> & Readonly<{
      /** Existing originating request identity, diagnostic only. */
      operationRequestId?: string;
      /** Immediate host-stamped caller retained across an Account execution hop. */
      caller?: PluginInvocationCaller;
      /** An Account Action's step runs on its target's plugin surface, whatever surface started the parent. */
      admittedPluginActionSurface?: 'plugin';
    }>;
  managedProviderOperationAuthority?: ManagedProviderOperationAuthority;
  executeAdmittedSessionCollectorRead?: Parameters<typeof import('./executeContributedAction').executeContributedAction>[0]['executeAdmittedSessionCollectorRead'];
  observePluginExecution?: HostActionOperationRuntime['observePluginExecution'];
  acquireRuntimeRegistryLease?: typeof acquireAuthoritativePluginRuntimeRegistryLease;
  requestCurrentIntent?: (request: TargetActionCurrentIntentRequest) => Promise<TargetActionCurrentIntentResult>;
  accountKeyMissing?: true;
  /** Transport-only callers may supply a default without replacing a bound host surface. */
  defaultInvocationSurface?: PluginActionSurface;
}> = {}): NonNullable<ActionExecutorDeps['invokeContributedAction']> {
  const acquire = input.acquireRuntimeRegistryLease ?? acquireExecutableAuthoritativePluginRuntimeRegistryLease;
  return async ({ action, input: actionInput, clientId, messageActionReference, context, approvalExecutionOrigin, requiredDangerLevel, resolveEnvironmentApprovalScope, signal }) => {
    const { mountedSelectedActionInput, ...approvalContext } = context;
    const initiatingCaller = context.actionCaller;
    // Keep Workflow authorization on the host. The plugin receives the Automation occurrence in its existing SDK shape.
    // A call relayed from the App arrives with its plugin caller already admitted; the handler sees that same caller.
    const caller = input.inheritedInvocation?.caller ?? projectAutomationInvocationCaller(initiatingCaller)
      ?? projectPluginInvocationCaller(initiatingCaller);
    const expectedContributorOccurrenceId = context.expectedContributedActionOccurrenceId;
    // Default-only markers select native confirmation policy; only a bound
    // digest carries Account relay consent for this exact invocation.
    const hasCarriedConsent = context.presentUserConfirmation?.actionId === ACTION_INVOKE_ACTION_ID_V1
      && context.presentUserConfirmation.inputDigest !== undefined;
    const requestedSignal = signal ?? context.signal ?? new AbortController().signal;
    const observation = context.machineServiceLogsResource?.observation;
    const invocationSignal = observation ? AbortSignal.any([requestedSignal, observation.signal]) : requestedSignal;
    invocationSignal.throwIfAborted();
    const surface = readContributedActionInvocationSurface(context.surface) ?? input.defaultInvocationSurface;
    if (!surface) return { ok: false, errorCode: 'contributed_action_unavailable', error: 'contributed_action_unavailable' };
    const externalActionContext = projectExternalActionContext(
      context,
      approvalExecutionOrigin !== undefined || Boolean(input.executeAdmittedSessionCollectorRead
        || context.externalRequesterPolicy?.admittedSessionCollector),
    );
    if (
      context.externalActionExecutionAuthorization !== undefined
      && externalActionContext === null
    ) {
      return projectContributedActionFailure({ errorCode: 'approval_context_unavailable',
        error: 'The machine did not receive the complete signed approval context for this action.',
        actionHandlerInvocation: 'notStarted' });
    }
    if (hasCarriedConsent) {
      const wrapper = { action,
        ...(actionInput === undefined ? {} : { input: actionInput }),
        ...(clientId === undefined ? {} : { clientId }),
        ...(expectedContributorOccurrenceId === undefined ? {} : { expectedContributorOccurrenceId }),
        ...(messageActionReference ? { messageActionReference } : {}) };
      const admission = admitAccountActionInvokeConfirmationV1(wrapper, context,
        fingerprintPluginAccountActionConfirmation({ input: wrapper, pluginId: action.pluginId }));
      if (!admission.admitted) {
        logExternalActionCurrentIntentMismatch(admission.mismatch.field, {
          lookupBranch: 'account_confirmation',
          hasConfirmation: context.presentUserConfirmation !== undefined,
          hasApproval: context.presentUserApproval !== undefined,
        });
        return projectContributedActionFailure({ errorCode: 'plugin_action_current_intent_mismatch',
          error: 'plugin_action_current_intent_mismatch', actionHandlerInvocation: 'notStarted',
          data: { details: { currentIntentMismatch: admission.mismatch } } });
      }
      approvalContext.hostReviewedChild = createHostReviewedChildPortV1({
        actionId: ACTION_INVOKE_ACTION_ID_V1, input: wrapper, context: approvalContext, reviewAdmitted: true,
      });
    }
    const lease = await acquire({ signal: invocationSignal });
    let purposeActivation: ManagedProviderOperationAuthorityActivation | undefined;
    try {
      const { executeContributedAction } = await import('./executeContributedAction');
      invocationSignal.throwIfAborted();
      // The relay's Account custody belongs to the reviewed wrapper. Bind it
      // to this executor's occurrence only after admitting the exact wrapper.
      const accountSelection = expectedContributorOccurrenceId !== undefined && lease.registry.executionRealm === 'account'
        ? lease.registry.readAccountExecutionSelection?.(action.pluginId) : undefined;
      const admittedOccurrenceId = accountSelection?.kind === 'available' && accountSelection.custodyId === expectedContributorOccurrenceId
        ? lease.registry.readPluginOccurrenceId?.(action.pluginId) ?? expectedContributorOccurrenceId
        : expectedContributorOccurrenceId;
      const machine = context.invocationServices?.managedMachine;
      const launch = machine?.launch;
      const seed = context.invocationServices?.connectedAccountPurposeBinding;
      const contribution = launch && resolveRetainedMachineProvisioner(lease.registry.contributes.machineProvisioners, launch);
      const role = contribution?.identity.pluginId === action.pluginId
        ? readMachineProvisionerActionRolesV1(contribution.definition).find(candidate => candidate.action === action.localId)?.role : undefined;
      if (launch?.provider.pluginId === action.pluginId && seed?.managedOperation && !role) {
        return { ok: false, errorCode: 'provider_unavailable', error: 'provider_unavailable' };
      }
      let admittedManagedProviderOperation: AdmittedManagedProviderOperationExecutionRequest | undefined;
      const binding = seed ? captureConnectedAccountInvocationPurposeBinding(seed, action) : undefined;
      if (binding) {
        const authority = input.managedProviderOperationAuthority;
        if (!authority) return { ok: false, errorCode: 'plugin_connected_account_binding_unavailable', error: 'plugin_connected_account_binding_unavailable' };
        const declaration = readResolvedActionContribution(lease.registry.contributes, action);
        const admittedBinding = { ...binding, ...(declaration?.pluginVersion ? { actionOperation: {
          pluginVersion: declaration.pluginVersion, signal: invocationSignal,
          resolveRequestHeaders: createExternalActionRequesterServerRequestHeaders(context),
        } } : {}) };
        purposeActivation = await authority.activate({ ...admittedBinding, requestAuthUses: [],
          ...(context.recordOperationCredentialUse ? { recordOperationCredentialUse: context.recordOperationCredentialUse } : {}),
        });
      }
      if (machine && role && contribution) {
        admittedManagedProviderOperation = { managedId: machine.id, homeId: machine.homeId, intentRevision: machine.intentRevision,
          accountMachine: machine, ...(binding ? { purposeBinding: binding } : {}), role,
          contribution: { ...contribution.identity, occurrenceId: lease.registry.readPluginOccurrenceId?.(action.pluginId) ?? '' },
          ...(purposeActivation?.exactPurposeBindingSubjectId ? { exactPurposeBindingSubjectId: purposeActivation.exactPurposeBindingSubjectId } : {}),
          ...(purposeActivation?.executeBrokeredAction ? { executeBrokeredAction: purposeActivation.executeBrokeredAction } : {}),
          isCurrent: () => !invocationSignal.aborted && (!binding || binding.isCurrent()) && (!purposeActivation || purposeActivation.isCurrent()),
        };
      }
      const attempt = await executeContributedAction({
        runtimeRegistry: lease.registry,
        ...input.inheritedInvocation,
        ...(input.executeAdmittedSessionCollectorRead
          ? { executeAdmittedSessionCollectorRead: input.executeAdmittedSessionCollectorRead } : {}),
        actionId: buildQualifiedPluginContributionKey(action),
        input: actionInput,
        ...(observation ? { readObservation: {
          invalidate() { observation.retire(new PluginError({ code: 'plugin_action_read_observation_unavailable' })); },
          emit: async (value: unknown) => { await observation.emit(ManagedServiceNativeLogResultV1Schema.parse(value), 'pages'); },
          retire: (error?: import('@happier-dev/protocol/plugins/errors').PluginErrorContract) => observation.retire(error),
          accept: (subscription: import('@happier-dev/plugin-sdk').Disposable) => observation.accept(subscription),
        } } : {}),
        ...(admittedOccurrenceId === undefined ? {} : { expectedContributorOccurrenceId: admittedOccurrenceId }),
        ...(clientId === undefined ? {} : { clientId }),
        ...(messageActionReference ? { messageActionReference } : {}),
        ...(requiredDangerLevel ? { requiredDangerLevel } : {}),
        ...(input.executeAdmittedSessionCollectorRead || context.admittedReadOnlyContributedAction
          ? { requiredReadOnly: true as const } : {}),
        ...(resolveEnvironmentApprovalScope ? { resolveEnvironmentApprovalScope } : {}),
        approvalContext,
        ...(context.contributedActionExecutionOrigin ? {
          captureExecutionOrigin: true as const,
          ...(context.contributedActionExecutionOrigin.expectedExecutionOrigin === undefined ? {} : {
            expectedExecutionOrigin: context.contributedActionExecutionOrigin.expectedExecutionOrigin }),
          ...(context.contributedActionExecutionOrigin.expectedExecutionRouting === undefined ? {} : {
            expectedExecutionRouting: context.contributedActionExecutionOrigin.expectedExecutionRouting }),
        } : {}),
        ...(context.actionsSettings ? { actionsSettings: context.actionsSettings } : {}),
        ...(admittedManagedProviderOperation ? { admittedManagedProviderOperation } : {}),
        ...(!admittedManagedProviderOperation && purposeActivation && (purposeActivation.exactPurposeBindingSubjectId || purposeActivation.executeBrokeredAction) ? { admittedConnectedAccountPurposeBinding: {
          ...(purposeActivation.exactPurposeBindingSubjectId ? { exactPurposeBindingSubjectId: purposeActivation.exactPurposeBindingSubjectId } : {}),
          ...(purposeActivation.executeBrokeredAction ? { executeBrokeredAction: purposeActivation.executeBrokeredAction } : {}),
          isCurrent: () => !invocationSignal.aborted && purposeActivation!.isCurrent(),
        } } : {}),
        ...(approvalExecutionOrigin ? { approvalExecutionOrigin } : {}),
        ...(input.daemonHoldsApprovalWaiter ? { daemonHoldsApprovalWaiter: true as const } : {}),
        ...(input.requestCurrentIntent ? { requestCurrentIntent: input.requestCurrentIntent } : {}),
        ...(input.accountKeyMissing ? { accountKeyMissing: true as const } : {}),
        context: {
          ...(input.inheritedInvocation?.operationRequestId === undefined ? {}
            : { operationRequestId: input.inheritedInvocation.operationRequestId }),
          ...(input.observePluginExecution ? { observePluginExecution: input.observePluginExecution } : {}),
          surface,
          invocationSurface: context.mountedHostedUiAction ? 'ui' : surface,
          // An Action calls its reviewed child as a plugin would. A Run's own step stays the step, also with a person's yes.
          ...(input.inheritedInvocation?.admittedPluginActionSurface
            || readHostReviewedChildRootV1(approvalContext, formatQualifiedPluginActionId(action), actionInput)
            && !readHostReviewedChildOperationV1(approvalContext, formatQualifiedPluginActionId(action), actionInput)?.approvedBy
            ? { admittedPluginActionSurface: 'plugin' as const } : {}),
          ...(mountedSelectedActionInput ? {
            selectedActionInputCarrier: mountedSelectedActionInput.carrier,
            isMountedCallerCurrent: mountedSelectedActionInput.isMountedCallerCurrent,
          } : {}),
          initiatingActionCaller: initiatingCaller ?? { kind: 'host' },
          ...(caller ? { caller } : {}),
          ...(externalActionContext ? { externalActionContext } : {}),
          ...(typeof context.defaultSessionId === 'string' ? { defaultSessionId: context.defaultSessionId } : {}),
          ...(input.executeAdmittedSessionCollectorRead ? { approvalInputCustody: 'live_only' as const } : {}),
          signal: invocationSignal,
        },
      });
      if (!attempt.matched) return { ok: false, errorCode: 'contributed_action_unavailable', error: 'contributed_action_unavailable' };
      if (attempt.result.ok) {
        if (attempt.result.executionOrigin) context.contributedActionExecutionOrigin?.onExecuted(attempt.result.executionOrigin);
        const { executionOrigin: _executionOrigin, executionMaterialization: _executionMaterialization,
          deferredApprovalArtifactId: _deferredApprovalArtifactId, ...result } = attempt.result;
        return result;
      }
      if (attempt.result.errorCode === 'client_ambiguous' && attempt.result.actionHandlerInvocation === 'notStarted') {
        return { ok: false, errorCode: attempt.result.errorCode, error: attempt.result.error,
          details: attempt.result.data };
      }
      // The target already owns classification and redaction. Match the host
      // contribution bridge's published PluginError envelope inside Action's
      // existing details field; private top-level transport data is stripped
      // by ordinary Action normalization.
      if (attempt.result.details !== undefined) return attempt.result;
      return withActionAutomationNoticesV1(projectContributedActionFailure(attempt.result), attempt.result.automationNotices);
    } finally {
      try {
        await purposeActivation?.cleanup();
      } catch {
        logger.warnLocalFile('[Contributed Action] Credential teardown failed');
      }
      try {
        await lease.release();
      } catch {
        logger.warnLocalFile('[Contributed Action] Registry lease release failed');
      }
    }
  };
}

export function createCommittedContributedActionDefinitionLister(input: Readonly<{
  tryAcquireRuntimeRegistryLease?: typeof tryAcquireAuthoritativePluginRuntimeRegistryLease;
  onLeaseReleaseError?: () => void;
}> = {}): NonNullable<ActionExecutorDeps['listContributedActionDefinitions']> {
  const tryAcquire = input.tryAcquireRuntimeRegistryLease ?? tryAcquireAuthoritativePluginRuntimeRegistryLease;
  const list: NonNullable<ActionExecutorDeps['listContributedActionDefinitions']> = (selection) => {
    const lease = tryAcquire();
    if (!lease) return [];
    try {
      return listRuntimeContributedActionDefinitions(lease.registry, selection);
    } finally {
      void lease.release().catch(() => input.onLeaseReleaseError?.());
    }
  };
  return Object.assign(list, { resolveExact: (id: Parameters<NonNullable<typeof list.resolveExact>>[0]) => {
    const lease = tryAcquire();
    if (!lease) return { status: 'unknown' as const };
    try { return resolveRuntimeContributedActionDefinition(lease.registry, id); }
    finally { void lease.release().catch(() => input.onLeaseReleaseError?.()); }
  } });
}

export function resolveRuntimeContributedActionDefinition(
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'targetActionInvocations'> | null | undefined,
  id: Parameters<NonNullable<NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>['resolveExact']>>[0],
): ReturnType<NonNullable<NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>['resolveExact']>> {
  const identity = parseQualifiedPluginActionId(id);
  if (!registry || !identity) return { status: 'unknown' };
  const resolution = resolveActionContribution(registry.contributes, identity);
  if (resolution.status !== 'available') return resolution;
  const definition = projectRuntimeActionDefinition(registry, resolution.action);
  return definition ? { status: 'available', definition } : { status: 'unknown' };
}

/** The committed lease and in-runtime SDK dispatcher share the same declaration projection. */
export function listRuntimeContributedActionDefinitions(
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'targetActionInvocations'> | null | undefined,
  selection?: Parameters<NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>>[0],
): readonly ActionDefinitionV1[] {
  const targetActionInvocations = registry?.targetActionInvocations;
  if (!registry || !targetActionInvocations) return [];
  const identity = selection ? parseQualifiedPluginActionId(selection.id) : null;
  const selected = identity ? readResolvedActionContribution(registry.contributes, identity) : null;
  const actions = selection ? selected ? [selected] : [] : registry.contributes.actions;
  return Object.freeze(actions.flatMap(action => {
    const definition = projectRuntimeActionDefinition(registry, action);
    return definition ? [definition] : [];
  }));
}

function projectRuntimeActionDefinition(
  registry: Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'targetActionInvocations'>,
  action: ResolvedActionContribution,
): ActionDefinitionV1 | null {
  const identity = action.identity;
  if (!identity || identity.localId !== action.definition.id
    || registry.targetActionInvocations?.evaluateCatalogPolicy(identity.pluginId, identity.localId).outcome !== 'visible') return null;
  return projectDefinition(action.definition, identity, registry.contributes.subjectKinds ?? [], action.localizedPresentation);
}

/** Re-read the same current, policy-filtered catalog used by discovery. */
export function createCommittedContributedActionSchemaReader(
  listDefinitions: NonNullable<ActionExecutorDeps['listContributedActionDefinitions']>,
): NonNullable<ActionExecutorDeps['readContributedActionSchemas']> {
  return async (actionId, signal) => {
    signal?.throwIfAborted();
    const identity = parseQualifiedPluginActionId(actionId);
    if (!identity) return null;
    const qualifiedId = formatQualifiedPluginActionId(identity);
    const resolved = listDefinitions.resolveExact?.(qualifiedId);
    const selected = resolved
      ? (resolved.status === 'available' && resolved.definition.id === actionId ? resolved.definition : undefined)
      : listDefinitions({ id: qualifiedId }).find(candidate => candidate.id === actionId);
    if (!selected) return null;
    if (admittedProjectedActionDefinitions.has(selected as ActionDefinitionV1)) {
      const admitted = selected as ActionDefinitionV1;
      return { inputSchema: admitted.inputSchema,
        ...(admitted.outputSchema === undefined ? {} : { outputSchema: admitted.outputSchema }) };
    }
    const definition = ActionDefinitionV1Schema.safeParse(selected);
    if (!definition.success) return null;
    return { inputSchema: definition.data.inputSchema,
      ...(definition.data.outputSchema === undefined ? {} : { outputSchema: definition.data.outputSchema }) };
  };
}

/** Catalog/schema identity and Resource authority are shared by discovery and target dispatch. */
export function createRegistryInputTypeDeps(runtime: Pick<ResolvedExecutablePluginRuntimeRegistry,
  'contributes' | 'readUiResource'>): Required<Pick<ActionExecutorDeps, 'resolveInputType' | 'readInputTypeResource'>> {
  return {
    resolveInputType: async (identity, context) => {
      context.signal?.throwIfAborted();
        const registry = runtime.contributes;
        const occurrenceId = registry.occurrenceIdsByPluginId?.[identity.pluginId];
        const candidates = (registry.inputTypes ?? []).filter(entry =>
          entry.identity.pluginId === identity.pluginId && entry.identity.localId === identity.localId);
        return occurrenceId && candidates.length === 1
          ? { identity: candidates[0]!.identity, occurrenceId, definition: candidates[0]!.definition } : null;
    },
    readInputTypeResource: async ({ type, resource, context, sessionId, query }) => {
        const registry = runtime.contributes;
        if (registry.occurrenceIdsByPluginId?.[type.identity.pluginId] !== type.occurrenceId) {
          return { ok: false, errorCode: 'input_type_retired', error: 'input_type_retired' };
        }
        const types = (registry.inputTypes ?? []).filter(entry => entry.identity.pluginId === type.identity.pluginId
          && entry.identity.localId === type.identity.localId);
        const declared = types.length === 1 ? inputTypeResourceReference({ ...type, definition: types[0]!.definition }) : null;
        if (!declared || declared.pluginId !== resource.pluginId || declared.localId !== resource.localId) {
          return { ok: false, errorCode: 'input_type_options_unavailable', error: 'input_type_options_unavailable' };
        }
        const occurrenceId = registry.occurrenceIdsByPluginId?.[resource.pluginId];
        const candidates = registry.resources.filter(entry => entry.pluginId === resource.pluginId
          && entry.definition.id === resource.localId);
        const read = runtime.readUiResource;
        if (!read || !occurrenceId || candidates.length !== 1) {
          return { ok: false, errorCode: 'input_type_options_unavailable', error: 'input_type_options_unavailable' };
        }
        const definition = candidates[0]!.definition;
        // A headless form has no mounted surface; do not manufacture a surface proof.
        if (definition.source === 'dynamic' && definition.scope === 'surface') {
          return { ok: false, errorCode: 'input_type_options_unavailable', error: 'input_type_options_unavailable' };
        }
        const requesterAccountId = context.externalActionExecutionAuthorization?.binding.accountId
          ?? (typeof context.runtimeAccountId === 'string' && context.runtimeAccountId.trim().length > 0
            ? context.runtimeAccountId.trim() : undefined);
        const requesterContext = Object.freeze({
          agentCaller: context.surface === 'agent' || context.surface === 'mcp',
          ...(context.authority ? { authority: context.authority } : {}),
          approvalContext: context,
        });
        let result: Awaited<ReturnType<typeof read>>;
        try {
          result = await read({
            ...(requesterAccountId ? { requesterAccountId } : {}),
            requesterContext,
            callerPluginId: resource.pluginId, resourceId: resource.localId,
            expectedCallerOccurrenceId: occurrenceId,
            ...(query ? { query } : {}),
            ...(definition.source === 'dynamic' && definition.scope === 'session' && sessionId
              ? { context: { kind: 'session' as const, sessionId } } : {}),
            ...(context.signal ? { signal: context.signal } : {}) });
        } catch (error) {
          if (!isPluginError(error)) throw error;
          return { ok: false, errorCode: error.code, error: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
            ...(error.data.failureCause === undefined ? {} : { failureCause: error.data.failureCause }) };
        }
        if (result.contentType !== 'application/json') {
          return { ok: false, errorCode: 'input_type_options_invalid', error: 'input_type_options_invalid' };
        }
        try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)) as unknown; }
        catch { return { ok: false, errorCode: 'input_type_options_invalid', error: 'input_type_options_invalid' }; }
    },
  };
}

/** Input types resolve from the serving catalog while its incumbent lease is held. */
export function createCommittedInputTypeDeps(input: Readonly<{
  acquireRuntimeRegistryLease?: typeof acquireAuthoritativePluginRuntimeRegistryLease;
}> = {}): Required<Pick<ActionExecutorDeps, 'resolveInputType' | 'readInputTypeResource'>> {
  const acquire = input.acquireRuntimeRegistryLease ?? acquireAuthoritativePluginRuntimeRegistryLease;
  return {
    resolveInputType: async (identity, context) => {
      const lease = await acquire();
      try { return await createRegistryInputTypeDeps(lease.registry).resolveInputType(identity, context); }
      finally { await lease.release(); }
    },
    readInputTypeResource: async request => {
      const lease = await acquire();
      try { return await createRegistryInputTypeDeps(lease.registry).readInputTypeResource(request); }
      finally { await lease.release(); }
    },
  };
}
