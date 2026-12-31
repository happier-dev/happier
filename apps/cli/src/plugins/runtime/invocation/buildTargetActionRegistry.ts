import { captureConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import type { readGithubManagedRepositoryHookSource } from '@happier-dev/plugins-scm-github/managed-repository-webhook';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import type { ManagedPluginWebhookRequestV1, ManagedPluginWebhookResultV1 } from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import { GITHUB_BROKER_WATCHER_V1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { readPluginInvocationRequester, readRequestPluginData } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { logger } from '@/ui/logger';
import { readRestrictedDeploymentTeamPickerV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionPurposeBindingAdmission, type ExecuteTeamCredentialBrokerAction } from '@/daemon/connectedServices/purposeBindings/teamDirectMaterialAdmission';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginContributionIdentity } from '@happier-dev/protocol/plugins/contribution-identity';
import { deriveActivationTargetRegistrationRights } from '../lifecycle/activation/targets';
import type { PluginActionPresentUserGatePolicy, PluginSourceCustodyV1 } from '@happier-dev/protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AutomationEventActionHttpCallerV1 } from '@happier-dev/protocol/automations/event';
import type { AutomationEventSourceDefinitionV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import type { ScmHostingPullRequestLifecycleV1 } from '@happier-dev/protocol/scm/pullRequestLifecycleV1';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { readTargetActionSecretInputs } from './targetActionSecretInputs';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { InputFieldHint, InputOption } from '@happier-dev/protocol/inputs';
import { resolveInputTypeOptions, readInputFieldOptionsConstraint, readInputFieldSelectedValues, validateInputTypeValue, validateInputFieldValue } from '@happier-dev/protocol/inputs/runtime';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createRegistryInputTypeDeps } from './actions/createCommittedContributedActionDeps';
import type { ResolvedExecutablePluginRuntimeRegistry } from '../resolveExecutablePluginRuntimeRegistry';

import type { ResolvedActionAdmittedTarget, ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import type { ContributionRuntimeRegistration } from '@/plugins/runtime/api/registrationRightsHost';
import type { PluginTargetActivationFact } from '@/plugins/runtime/lifecycle/activation/facts';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';

import {
    createTargetActionInvocationRegistry,
    type TargetActionDefinition,
    type DesignBuildHostScope,
    type TargetActionInvocationRegistration,
} from './targetActionRegistry';
import {
    resolveCatalogTargetActionPolicy,
    type ResolvedTargetAction,
} from './actionExecutor';
import type {
    ResolveTargetActionHostBinding,
    ResolveTargetActionHostPolicy,
} from '../hostAccess/resolve';
import {
    evaluateTargetActionCatalogPolicy,
    resolveInvocationContributionPolicyFacts,
    resolveTargetActionAvailability,
    type TargetActionAuthorizationFacts,
} from '../policy/evaluate';
import type { BeginPluginInvocationDiagnosticScope, CreatePluginInvocationServices, PluginInvocationServicesSeed } from './services/types';
import type { HostCurrentSessionUiServices } from '@/agent/runtime/state/currentSessionUiTypes';
import {
    revalidateRegistryConnectedAccountActionFormInput,
    resolveRegistryConnectedAccountActionPurposeBindingSnapshot,
    type ResolveRegistryConnectedAccountOptionalAccess,
    type ResolveRegistryCurrentAutomationEventHistoryGapSource,
} from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import type { ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import type {
    JsonValue,
    PluginInvocationContext,
} from '@happier-dev/plugin-sdk';
import type { ActionHandler, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError, isPluginError } from '@happier-dev/plugin-sdk';
import { createAccountInvocationContext } from './createAccountInvocationContext';
import { readPluginActionInputParser, readPluginActionReadObserver, readPluginActionResultParser } from '@happier-dev/cli-common/plugins/registration/actionInputParser';
import type { DeploymentTargetRoleAdmissionHost } from '@/deployments/targets/admitDeploymentTargetRoleForHost';
import { admitDeploymentTargetCredentialPrincipalForHost } from '@/deployments/targets/admitDeploymentTargetCredentialPrincipalForHost';
import {
    DeploymentTargetCredentialPrincipalV1Schema,
    DeploymentTargetInspectDraftInputV1Schema,
    DeploymentTargetRoleInputSchemasV1,
    type DeploymentTargetRoleV1,
} from '@happier-dev/protocol/plugins/contributions/v2';
import { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { resolveRegistryConnectedAccountActionCredentialPurposeAuthorization } from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import { readHostReviewedChildOperationV1, invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { hasInstalledRuntimeAccountCustody } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readHostAdmittedReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { WorkflowTriggerFixedReadReviewV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { ReadWorkflowFixedReadConnectedAccountV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createExternalActionRequesterServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';

type BindingSnapshot = Awaited<ReturnType<typeof resolveRegistryConnectedAccountActionPurposeBindingSnapshot>>;

function requireReviewedFixedReadAccount(snapshot: BindingSnapshot) {
    if ('status' in snapshot) throw new PluginError({ code: snapshot.code, message: snapshot.message });
    const [selection] = snapshot.bindingSelections ?? [];
    if (!selection?.reviewedAccount || snapshot.bindingSelections?.length !== 1 || snapshot.purposes.length !== 1
        || snapshot.teamResourceSelections?.length || snapshot.accountSelections?.length || snapshot.directMaterialOrigins?.length) {
        throw new PluginError({ code: 'plugin_host_access_resource_not_selected' });
    }
    return selection.reviewedAccount;
}

type TargetRegistration = Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}>;

function describeInputFieldRefusal(
    field: InputFieldHint,
    validation: Exclude<ReturnType<typeof validateInputFieldValue>, { status: 'valid' }>,
) {
    return {
        status: validation.status,
        code: validation.reasonCode,
        message: validation.reasonCode === 'input_type_option_invalid'
            ? `${resolvePluginLocalizedStringV2Text(field.title)}: That choice isn’t available anymore. Choose another.`
            : 'Input value is invalid',
    };
}

function readAdmittedTargetDefinition(target: ResolvedActionAdmittedTarget): TargetActionDefinition {
    const declaration = target.declaration;
    return Object.freeze({
        id: declaration.id,
        ...(declaration.personOnly ? { personOnly: declaration.personOnly } : {}),
        dangerLevel: declaration.dangerLevel,
        ...(declaration.readOnly === undefined ? {} : { readOnly: declaration.readOnly }),
        ...(declaration.returnsContent === undefined ? {} : { returnsContent: declaration.returnsContent }),
        ...(declaration.approvalScope === undefined ? {} : { approvalScope: declaration.approvalScope }),
        ...(declaration.confirmationWhen === undefined ? {} : { confirmationWhen: declaration.confirmationWhen }),
        ...(declaration.sessionTarget === undefined ? {} : { sessionTarget: declaration.sessionTarget }),
        scopes: declaration.scopes,
        surfaces: target.surfaces,
        ...(declaration.dangerLevel === 'safe' || declaration.confirmation === undefined
            ? {}
            : { confirmation: declaration.confirmation }),
        ...(declaration.inputSchema === undefined ? {} : { inputSchema: declaration.inputSchema }),
        ...(declaration.resultSchema === undefined ? {} : { resultSchema: declaration.resultSchema }),
        ...(declaration.availability === undefined ? {} : { availability: declaration.availability }),
        ...(declaration.operation === undefined
            ? {}
            : { operation: declaration.operation }),
        hostAccessRequests: target.hostAccessRequests,
    });
}

/**
 * Re-enters an opaque committed Action registration only after this daemon
 * owner has selected the target realm. The target registry validates both
 * JSON input and result around this call.
 */
async function invokeCapturedActionHandler(
    handler: Extract<ContributionRuntimeRegistration, Readonly<{ family: 'actions' }>>['value'],
    input: JsonValue,
    context: PluginInvocationContext,
    account = false,
    readAccountScope?: (signal: AbortSignal) => Promise<PluginAccountActionContext['accountScope']>,
    decideCanvasEditProposal?: PluginAccountActionContext['services']['decideCanvasEditProposal'],
    designBuilds?: PluginAccountActionContext['services']['designBuilds'],
): Promise<Awaited<ReturnType<ActionHandler>>> {
    if (!account) return Reflect.apply(handler, undefined, [input, context]);
    return Reflect.apply(handler, undefined, [input, createAccountInvocationContext(context,
        await readAccountScope?.(context.signal), decideCanvasEditProposal, designBuilds)]);
}

export function buildTargetActionInvocationRegistry(params: Readonly<{
    contributes: ResolvedContributionRegistry;
    admitContributedSessionReadSet?: Parameters<typeof createTargetActionInvocationRegistry>[0]['admitContributedSessionReadSet'];
    resourceSessionHomeServerId?: string;
    executionRealm?: 'account';
    publishDocumentListener?: import('@/api/api').ApiClient['publishDocumentListener'];
    bindNativeDaemonAction?(identity: Readonly<{ pluginId: string; localId: string; sourceCustody: PluginSourceCustodyV1 }>,
        invokeDefault: TargetActionInvocationRegistration['handler']):
        TargetActionInvocationRegistration['handler'] | undefined;
    /** Authenticated scope captured by the Account runtime; absent is unavailable. */
    readAccountScope?(signal: AbortSignal): Promise<PluginAccountActionContext['accountScope']>;
    bindCanvasEditDecision?(context: ActionExecutorContext): PluginAccountActionContext['services']['decideCanvasEditProposal'];
    prepareDesignBuildAudience?: Parameters<typeof createTargetActionInvocationRegistry>[0]['prepareDesignBuildAudience'];
    bindDesignBuilds?(context: ActionExecutorContext, invocation: PluginInvocationContext, hostScope?: DesignBuildHostScope): PluginAccountActionContext['services']['designBuilds'];
    /** The same runtime-owned Resource reader used by Action options discovery. */
    readRuntimeRegistry?(): (Pick<ResolvedExecutablePluginRuntimeRegistry, 'contributes' | 'readUiResource'>
        & Partial<Pick<ResolvedExecutablePluginRuntimeRegistry, 'projectManagedServices'>>) | null;
    ensureEnvironmentServices?: import('@/plugins/runtime/invocation/services/environmentServiceRecovery').EnsureEnvironmentServices;
    readCurrentPluginOccurrenceId?(pluginId: string): PluginRuntimeOccurrenceId | null;
    readCurrentPluginSourceCustody?(pluginId: string): PluginSourceCustodyV1 | null;
    /** Resolved runtime-owned dispatch-time caller provenance lookup. */
    resolveCurrentPluginMaterializationRef?(pluginId: string): import('@happier-dev/protocol').PluginMachineMaterializationRefV1 | null;
    targetRegistrations: readonly TargetRegistration[];
    /** Static facts for immutable fixture/cold registries. */
    targetActivationFacts?: readonly PluginTargetActivationFact[];
    /** Reads mutable generation facts at each refresh/lazy activation boundary. */
    readTargetActivationFacts?: () => readonly PluginTargetActivationFact[];
    resolveAuthorizationFacts: (action: ResolvedTargetAction, purpose?: 'declaration') => TargetActionAuthorizationFacts;
    /** Read-only runtime final-policy owner; this registry only delegates. */
    resolvePresentUserGatePolicy?: (
        pluginId: string,
        localId: string,
    ) => PluginActionPresentUserGatePolicy | null;
    resolveHostBinding: ResolveTargetActionHostBinding;
    resolveHostPolicy: ResolveTargetActionHostPolicy;
    createServices: CreatePluginInvocationServices;
    readCurrentTargetedDeclarations?(pluginId: string, signal?: AbortSignal,
        resolveMachine?: PluginInvocationServicesSeed['resolveAccountSourceMachine']): Promise<import('@happier-dev/cli-common/plugins/registration').TargetedContributionManifestSnapshot>;
    createAccountSourceMachineResolver?(seed: PluginInvocationServicesSeed): PluginInvocationServicesSeed['resolveAccountSourceMachine'];
    prepareInvocationServices?(input: Readonly<{ pluginId: string; localId: string; family?: 'actions' | 'deploymentTargets' }>): Promise<void>;
    beginDiagnosticScope?: BeginPluginInvocationDiagnosticScope;
    /** `purpose: 'result'` projects a successful result: credential material only, not declared operands. */
    redactDiagnosticText?: (
        scope: Readonly<{ pluginId: string; occurrenceId: string; correlationId: string }>,
        value: string,
        purpose?: 'result',
    ) => string;
    completeDiagnosticScope?: (
        scope: Readonly<{ pluginId: string; occurrenceId: string; correlationId: string }>,
    ) => void;
    resolveCurrentSessionUi?: (sessionId: string) => HostCurrentSessionUiServices | null;
    /** Exact declaration-routed Account truth for submitted dynamic form refs. */
    actionFormConnectedAccounts?: Pick<
        ConnectedAccountPurposeBindingOwner,
        'resolveBindingIntent'
    > & Partial<Pick<ConnectedAccountPurposeBindingOwner, 'activatePurposeBindings' | 'resolveBindingIntentSelection'>>
        & Partial<Pick<import('@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime').DaemonConnectedAccountPurposeBindingRuntime, 'admitActionPurposeBindings'>>;
    /**
     * Canonical host-only source resolver for declared history-gap recovery
     * bindings. The target Action lifecycle remains the operation owner.
     */
    resolveAutomationEventHistoryGapSource?: ResolveRegistryCurrentAutomationEventHistoryGapSource;
    bindAutomationEventWatcherRead?: Awaited<ReturnType<typeof import('../composition/automationAssembly').assembleAutomationRuntime>>['bindAutomationEventWatcherRead'];
    bindPreviewSourceRead?: Awaited<ReturnType<typeof import('../composition/automationAssembly').assembleAutomationRuntime>>['bindPreviewSourceRead'];
    resolveOptionalAccess?: ResolveRegistryConnectedAccountOptionalAccess;
    executeTeamCredentialBrokerAction?: ExecuteTeamCredentialBrokerAction;
    /** Captured invocation custody, never ambient daemon credential fallback. */
    readDeploymentTargetRoleAdmissionHost?(context: import('@happier-dev/protocol').ActionExecutorContext):
        Promise<DeploymentTargetRoleAdmissionHost | null>;
    resolveEnvironmentApprovalScope?: import('@happier-dev/protocol').ActionExecutorDeps['resolveEnvironmentApprovalScope'];
    readMachineLocalDatabaseAgentLevel: Parameters<typeof createTargetActionInvocationRegistry>[0]['readMachineLocalDatabaseAgentLevel'];
}>) {
    const admitBrokeredPurpose = params.executeTeamCredentialBrokerAction && createActionPurposeBindingAdmission({
        executeTeamCredentialBrokerAction: params.executeTeamCredentialBrokerAction,
    });
    const expectedActions = params.contributes.activationTargets.flatMap((target) => (
        deriveActivationTargetRegistrationRights(target).flatMap((right) => right.family === 'actions'
            ? [{ pluginId: target.pluginId, localId: right.localId }]
            : [])
    ));
    // Native apply descriptors carry opaque bearer placeholders. Treat their
    // declared operands as confidential even when a plugin omits input hints.
    const nativeCredentialApplyKeys = new Set((params.contributes.machineProvisioners ?? []).flatMap((entry) => {
        const localId = entry.definition.nativeCredentialDelivery?.apply;
        return localId ? [buildQualifiedPluginContributionKey(createPluginContributionIdentity({
            pluginId: entry.pluginId, localId,
        }))] : [];
    }));
    const readActions = () => {
        const targetActivationFacts = params.readTargetActivationFacts?.()
            ?? params.targetActivationFacts;
        if (!targetActivationFacts) {
            throw new Error('Target action registry requires current activation facts');
        }
        const expectedActionKeys = new Set<string>();
        const activePluginIds = new Set<string>();
        const activeActionFactByKey = new Map<string, PluginTargetActivationFact>();
        for (const fact of targetActivationFacts) {
            if (fact.status !== 'active') continue;
            activePluginIds.add(fact.pluginId);
            for (const required of fact.required) {
                if (required.family === 'actions') expectedActionKeys.add(`${fact.pluginId}\u0000${required.localId}`);
            }
            for (const bound of fact.bound) {
                if (bound.family === 'actions') {
                    const key = `${fact.pluginId}\u0000${bound.localId}`;
                    if (!activeActionFactByKey.has(key)) activeActionFactByKey.set(key, fact);
                }
            }
        }
        const actions = params.targetRegistrations.flatMap((entry) => {
            if (entry.registration.family !== 'actions') return [];
            const capturedHandler = entry.registration.value;
            const actionLookupKey = `${entry.pluginId}\u0000${entry.registration.localId}`;
            const hasActivePluginGeneration = activePluginIds.has(entry.pluginId);
            const activationFact = activeActionFactByKey.get(actionLookupKey);
            if (!activationFact) {
                // Cold activation deliberately retains diagnostics and may
                // retain a captured registration while the plugin is dormant
                // or unavailable. Such a plugin contributes no callable
                // Actions and must not poison unrelated catalog/hook reads.
                // If the plugin claims any active occurrence, however, a
                // mismatched registration is still invariant corruption and
                // remains fail-closed below.
                if (!hasActivePluginGeneration) return [];
                throw new Error(`Target action '${entry.pluginId}/actions/${entry.registration.localId}' is not backed by an active occurrence fact`);
            }
            const actionIdentity = createPluginContributionIdentity({
                pluginId: entry.pluginId,
                localId: entry.registration.localId,
            });
            const resolvedAction = readResolvedActionContribution(params.contributes, actionIdentity);
            if (
                !resolvedAction
                || resolvedAction.pluginId !== entry.pluginId
                || resolvedAction.definition.id !== entry.registration.localId
            ) {
                throw new Error(`Target action registration '${entry.pluginId}/actions/${entry.registration.localId}' has no matching resolved Action projection`);
            }
            const admittedTarget = resolvedAction.admittedTarget;
            if (!admittedTarget) {
                throw new Error(`Target action registration '${entry.pluginId}/actions/${entry.registration.localId}' has no admitted manifest action`);
            }
            const actionDefinition = admittedTarget.declaration;
            const inputParser = readPluginActionInputParser(capturedHandler);
            const resultParser = readPluginActionResultParser(capturedHandler);
            const observeRead = readPluginActionReadObserver(capturedHandler);
            const occurrenceId = params.readCurrentPluginOccurrenceId?.(entry.pluginId);
            const sourceCustody = params.readCurrentPluginSourceCustody?.(entry.pluginId);
            const secretInputs = readTargetActionSecretInputs(actionDefinition,
                nativeCredentialApplyKeys.has(buildQualifiedPluginContributionKey(actionIdentity)) ? ['bindings', 'ownedBindings'] : []);
            if (occurrenceId == null || occurrenceId !== entry.occurrenceId || sourceCustody == null) {
                throw new Error(`Target action '${entry.pluginId}/actions/${entry.registration.localId}' lacks host-stamped occurrence or source custody`);
            }
            const invokeDefault: TargetActionInvocationRegistration['handler'] = async (input, context, admitted, designBuildScope) => {
                const { authorization, bootstrap } = readPluginInvocationRequester(admitted);
                const sent = readRequestPluginData(authorization, bootstrap)
                    .find(({ pluginId }) => pluginId === entry.pluginId);
                return sent?.result !== undefined ? sent.result : await invokeCapturedActionHandler(
                    capturedHandler, input, context, actionDefinition.execution.target === 'account',
                    params.readAccountScope, actionDefinition.execution.target === 'account' && admitted
                        ? params.bindCanvasEditDecision?.({ ...admitted, signal: context.signal }) : undefined,
                    actionDefinition.execution.target === 'account' && admitted
                        ? params.bindDesignBuilds?.({ ...admitted, signal: context.signal }, context, designBuildScope) : undefined,
                );
            };
            expectedActionKeys.delete(`${entry.pluginId}\u0000${entry.registration.localId}`);
            return [{
                family: 'actions',
                pluginId: entry.pluginId,
                pluginVersion: activationFact.pluginVersion,
                occurrenceId,
                sourceCustody,
                localId: entry.registration.localId,
                title: admittedTarget.declaration.title,
                ...(admittedTarget.declaration.execution.target === 'account' ? { accountActionDeclaration: admittedTarget.declaration } : {}),
                definition: {
                    ...readAdmittedTargetDefinition(admittedTarget),
                    ...secretInputs,
                },
                ...(inputParser === undefined ? {} : { inputParser }),
                ...(resultParser === undefined ? {} : { resultParser }),
                ...(observeRead === undefined ? {} : { observeRead: (async (input, invalidate, context) =>
                    Reflect.apply(observeRead, undefined, [input, invalidate, actionDefinition.execution.target === 'account'
                        ? createAccountInvocationContext(context, await params.readAccountScope?.(context.signal)) : context])) satisfies NonNullable<TargetActionInvocationRegistration['observeRead']> }),
                handler: (actionDefinition.execution.target === 'daemon' ? params.bindNativeDaemonAction?.({
                    pluginId: entry.pluginId, localId: entry.registration.localId, sourceCustody,
                }, invokeDefault) : undefined) ?? invokeDefault,
            }];
        });
        const missing = expectedActionKeys.values().next().value;
        if (typeof missing === 'string') {
            const [pluginId, localId] = missing.split('\u0000');
            throw new Error(`Active target action '${pluginId}/actions/${localId}' has no committed registration`);
        }
        return actions;
    };
    const resolveCatalogAction = (
        pluginId: string,
        localId: string,
    ): ResolvedTargetAction | null => {
        const resolvedAction = readResolvedActionContribution(params.contributes,
            createPluginContributionIdentity({ pluginId, localId }));
        const target = resolvedAction?.admittedTarget;
        if (!resolvedAction || !target) return null;
        // Discovery consumes the same admitted declaration as invocation;
        // source/occurrence and all live policy are still read for this call.
        const declaration = target.declaration;
        const occurrenceId = params.readCurrentPluginOccurrenceId?.(pluginId);
        const sourceCustody = params.readCurrentPluginSourceCustody?.(pluginId);
        if (
            declaration.execution.target !== resolvedAction.definition.execution?.target
            || (params.executionRealm === 'account' && declaration.execution.target !== 'account')
            || (params.executionRealm !== 'account' && declaration.execution.target === 'account')
            || resolvedAction.pluginId !== pluginId || resolvedAction.definition.id !== localId
            || occurrenceId == null || sourceCustody == null
        ) return null;
        const activationFacts = params.readTargetActivationFacts?.() ?? params.targetActivationFacts;
        // No fact is a cold declaration; an explicit inactive fact for this
        // occurrence still suppresses a daemon contribution.
        if (declaration.execution.target === 'daemon' && activationFacts?.some(fact =>
            fact.pluginId === pluginId && fact.occurrenceId === occurrenceId && fact.status !== 'active')) return null;
        const availability = resolveTargetActionAvailability({
            availability: declaration.availability ?? undefined,
            facts: resolveInvocationContributionPolicyFacts(),
        });
        return resolveCatalogTargetActionPolicy({
            pluginId,
            localId,
            occurrenceId,
            sourceCustody,
            dangerLevel: declaration.dangerLevel,
            ...(declaration.confirmationWhen === undefined ? {} : { confirmationWhen: declaration.confirmationWhen }),
            scopes: declaration.scopes,
            surfaces: target.surfaces,
            hostAccessRequests: target.hostAccessRequests,
            ...(availability === undefined ? {} : { availability }),
            ...(declaration.dangerLevel === 'safe' || declaration.confirmation === undefined
                ? {}
                : { confirmation: declaration.confirmation }),
            resolveHostPolicy: params.resolveHostPolicy,
        });
    };

    const options = {
        actions: readActions(),
        executionRealm: params.executionRealm,
        subjectKinds: params.contributes.subjectKinds ?? [],
        expectedActions,
        readActions,
        ...(params.admitContributedSessionReadSet ? { admitContributedSessionReadSet: params.admitContributedSessionReadSet } : {}),
        ...(params.resourceSessionHomeServerId ? { resourceSessionHomeServerId: params.resourceSessionHomeServerId } : {}),
        ...(params.resolveEnvironmentApprovalScope ? { resolveEnvironmentApprovalScope: params.resolveEnvironmentApprovalScope } : {}),
        readMachineLocalDatabaseAgentLevel: params.readMachineLocalDatabaseAgentLevel,
        evaluateCatalogPolicy: ({ pluginId, localId }) => {
            const action = resolveCatalogAction(pluginId, localId);
            if (!action) {
                return Object.freeze({
                    outcome: 'unavailable' as const,
                    code: 'plugin_action_handler_missing',
                    requiresCurrentIntent: false,
                });
            }
            return evaluateTargetActionCatalogPolicy({
                action,
                authorizationFacts: params.resolveAuthorizationFacts(action, 'declaration'),
            });
        },
        ...(params.resolvePresentUserGatePolicy
            ? { resolvePresentUserGatePolicy: params.resolvePresentUserGatePolicy }
            : {}),
        resolveAuthorizationFacts: params.resolveAuthorizationFacts,
        resolveHostBinding: params.resolveHostBinding,
        createServices: (seed, ...args) => {
            const resolveAccountSourceMachine = params.createAccountSourceMachineResolver?.(seed);
            return params.createServices({ ...seed,
                ...(resolveAccountSourceMachine ? { resolveAccountSourceMachine } : {}),
                ...(params.readCurrentTargetedDeclarations ? { readCurrentTargetedDeclarations: (signal?: AbortSignal) =>
                    params.readCurrentTargetedDeclarations!(seed.plugin.id, signal, resolveAccountSourceMachine) } : {}),
            }, ...args);
        },
        ...(params.prepareDesignBuildAudience ? { prepareDesignBuildAudience: params.prepareDesignBuildAudience } : {}),
        ...(params.prepareInvocationServices ? { prepareInvocationServices: params.prepareInvocationServices } : {}),
        ...(params.beginDiagnosticScope
            ? { beginDiagnosticScope: params.beginDiagnosticScope }
            : {}),
        ...(params.redactDiagnosticText
            ? { redactDiagnosticText: params.redactDiagnosticText }
            : {}),
        ...(params.completeDiagnosticScope
            ? { completeDiagnosticScope: params.completeDiagnosticScope }
            : {}),
        ...(params.resolveCurrentPluginMaterializationRef
            ? {
                resolveCurrentPluginMaterializationRef:
                    params.resolveCurrentPluginMaterializationRef,
            }
            : {}),
        ...(params.readCurrentPluginOccurrenceId
            ? { readCurrentPluginOccurrenceId: params.readCurrentPluginOccurrenceId }
            : {}),
        ...(params.resolveCurrentSessionUi
            ? { resolveCurrentSessionUi: params.resolveCurrentSessionUi }
            : {}),
        revalidateActionFormInput: async (input) => {
            const identity = createPluginContributionIdentity({ pluginId: input.pluginId, localId: input.localId });
            const contribution = readResolvedActionContribution(params.contributes, identity);
            const definition = contribution?.definition;
            const roles = contribution?.admittedTarget?.deploymentTargetRoles;
            const draftCredentialBinding = definition?.connectedAccountPurposeBindings?.find(binding => binding.path === 'credentialRef');
            let admittedPurposeTarget: import('@happier-dev/protocol').QualifiedConnectedAccountPurposeBindingTargetV1 | undefined;
            let admittedTeamPrincipal: Extract<import('@happier-dev/protocol/plugins/contributions/v2').DeploymentTargetRoleCommonInputV1['credentialPrincipal'], { kind: 'team' }> | undefined;
            let admittedPlatformOperation: Extract<import('@happier-dev/protocol/teams/credentials/directMaterialV1').TeamCredentialDirectMaterialConsumerV1, { kind: 'platform_operation' }> | undefined;
            let admittedPurposeRuntime: ReturnType<typeof import('@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime').createDaemonConnectedAccountPurposeBindingRuntime> | undefined;
            let deploymentSource: PluginInvocationServicesSeed['deploymentSource'];
            let managedWorkloads: PluginInvocationServicesSeed['managedWorkloads'];
            let settleDataRemoval: ((remove: () => Promise<JsonValue | void>) => Promise<JsonValue | void>) | undefined;
            let branchEffect: import('@/deployments/targets/admitDeploymentTargetRoleForHost').DeploymentTargetRoleAdmissionForHost['branchEffect'];
            if (input.brokeredGrant) {
                const unavailable = (code = 'deployment_target_role_unavailable') => ({ status: 'unavailable' as const, code, message: code });
                const expectedBrokeredRef = {
                    teamId: input.brokeredGrant.teamId,
                    selection: {
                        source: 'team_resource' as const,
                        resourceId: input.brokeredGrant.resourceId,
                        deliveryMode: 'brokered' as const,
                    },
                };
                for (const binding of definition?.connectedAccountPurposeBindings ?? []) {
                    const rawValue = readInputPath(input.input, binding.path);
                    if (rawValue !== undefined
                        || binding.purpose === input.brokeredGrant.purpose.purpose
                        || (binding.path === 'credentialRef' && Boolean(roles?.length))) {
                        if (!sameStrictJsonValue(rawValue, expectedBrokeredRef)) {
                            throw new PluginError({
                                code: 'deployment_access_denied',
                                message: 'Brokered credential reference does not match admitted Team grant',
                            });
                        }
                    }
                }
                if (roles?.length) {
                    const isRoleName = (role: string): role is DeploymentTargetRoleV1 =>
                        Object.prototype.hasOwnProperty.call(DeploymentTargetRoleInputSchemasV1, role);
                    const matchesAnyRole = roles.some(binding => {
                        if (!isRoleName(binding.role)) return false;
                        const schema = DeploymentTargetRoleInputSchemasV1[binding.role];
                        if (binding.role === 'inspect' || binding.role === 'link' || binding.role.includes('.')) {
                            const project = (targetSchema: { shape: Record<string, unknown>; safeParse(v: unknown): { success: boolean } }) => {
                                if (!input.input || typeof input.input !== 'object' || Array.isArray(input.input)) return false;
                                const selected = Object.fromEntries(Object.keys(targetSchema.shape)
                                    .filter(key => Object.prototype.hasOwnProperty.call(input.input, key))
                                    .map(key => [key, Reflect.get(input.input as object, key)]));
                                return targetSchema.safeParse(selected).success;
                            };
                            return project(schema) || (binding.role === 'inspect' && project(DeploymentTargetInspectDraftInputV1Schema));
                        }
                        return schema.safeParse(input.input).success;
                    });
                    if (!matchesAnyRole) return unavailable('deployment_invalid');
                }
                if (readInputPath(input.input, 'credentialPrincipal') !== undefined) {
                    const principal = DeploymentTargetCredentialPrincipalV1Schema.safeParse(readInputPath(input.input, 'credentialPrincipal'));
                    const credentialRef = ConnectedAccountActionFormOwnOrTeamSelectionV1Schema.safeParse(readInputPath(input.input, 'credentialRef'));
                    if (!principal.success || !credentialRef.success) return unavailable('deployment_invalid');
                    const admitted = admitDeploymentTargetCredentialPrincipalForHost({
                        credentialPrincipal: principal.data,
                        credentialRef: credentialRef.data,
                    }, '');
                    // The executed Action and leased purpose come from the Home-signed brokeredGrant.
                    // Enforce Team, resource, and delivery-mode equality against the request principal
                    // and adopt the signed grant's purpose directly without re-deriving linked/unlinked rules.
                    if (admitted.kind !== 'team'
                        || admitted.teamId !== input.brokeredGrant.teamId
                        || admitted.selection.deliveryMode !== 'brokered'
                        || admitted.selection.resourceId !== input.brokeredGrant.resourceId) {
                        throw new PluginError({
                            code: 'deployment_access_denied',
                            message: 'Brokered credential principal does not match admitted Team grant',
                        });
                    }
                    admittedTeamPrincipal = { ...admitted, purpose: input.brokeredGrant.purpose };
                }
                if (!input.isCurrent()) return unavailable('plugin_action_generation_retired');
                // Validate input-type schemas and static choices on the custodian without
                // calling plugin-authored dynamic options resources (which lack the broker
                // lease and were already validated on the initiator before broker open).
                const runtime = params.readRuntimeRegistry?.() ?? { contributes: params.contributes };
                const inputTypeDeps = createRegistryInputTypeDeps(runtime);
                const context = {
                ...(input.approvalContext ?? {}),
                signal: input.signal,
                ...(input.sessionId ? { defaultSessionId: input.sessionId } : {}),
            };
                for (const field of resolveEffectiveInputFields({ inputHints: definition?.inputHints ?? undefined }, input.input)) {
                    if (!field.inputType) continue;
                    const value = readInputPath(input.input, field.path);
                    if (value === undefined) continue;
                    const selected = StrictJsonValueSchema.safeParse(value);
                    if (!selected.success) return { status: 'invalid', code: 'input_type_value_invalid', message: 'Input value is invalid' };
                    const type = 'hostType' in field.inputType ? undefined : await inputTypeDeps.resolveInputType(field.inputType, context);
                    if (type === null) return { status: 'unavailable', code: 'input_type_unavailable', message: 'Input type is unavailable' };
                    const custodianType = type && type.definition.options?.resource !== undefined
                        ? { ...type, definition: { ...type.definition, options: undefined } }
                        : type;
                    const validation = validateInputFieldValue({ field, value: selected.data, type: custodianType, options: undefined });
                    if (validation.status !== 'valid') return describeInputFieldRefusal(field, validation);
                    input.signal.throwIfAborted();
                    if (!input.isCurrent()) return { status: 'unavailable', code: 'input_type_retired', message: 'Input invocation is retired' };
                }
                return admittedTeamPrincipal
                    ? { status: 'admitted' as const, connectedAccountTeamPrincipal: admittedTeamPrincipal }
                    : null;
            } else if (roles?.length) {
                const unavailable = (code = 'deployment_target_role_unavailable') => ({
                    status: 'unavailable' as const, code, message: readDeploymentRefusalRecoveryV1(code)?.remedy ?? code,
                });
                const context = { ...input.approvalContext, signal: input.signal };
                const host = await params.readDeploymentTargetRoleAdmissionHost?.(context);
                if (!host) return unavailable();
                const qualifiedActionId = buildQualifiedPluginContributionKey(identity);
                const purposeAuthorization = resolveRegistryConnectedAccountActionCredentialPurposeAuthorization({ registry: params.contributes,
                    qualifiedActionId, fieldPath: 'credentialRef', requireSelect: false,
                    ...(params.resolveOptionalAccess ? { resolveOptionalAccess: params.resolveOptionalAccess } : {}) });
                const executionTarget = contribution?.admittedTarget?.declaration.execution.target;
                if (executionTarget !== 'account' && executionTarget !== 'daemon') return unavailable();
                try {
                    const { admitDeploymentTargetRoleForHost } = await import('@/deployments/targets/admitDeploymentTargetRoleForHost');
                    const admitted = await admitDeploymentTargetRoleForHost({ pluginId: input.pluginId, localId: input.localId,
                        bindings: roles, deploymentTargets: params.contributes.deploymentTargets, executionTarget, input: input.input, context, purposeAuthorization }, host);
                    const { createDeploymentTargetRoleSourceAdmissionForHost } = await import('@/deployments/targets/createDeploymentTargetRoleAdmissionHost');
                    const { createDeploymentTargetRoleExecEnvironmentForHost } = await import('@/deployments/targets/createDeploymentTargetRoleExecEnvironmentForHost');
                    const { createDeploymentTargetRoleWorkloadBindingForHost } = await import('@/deployments/targets/createDeploymentTargetRoleWorkloadBindingForHost');
                    branchEffect = admitted.branchEffect;
                    if (admitted.runDataRemoval) {
                        const removal = admitted.runDataRemoval;
                        settleDataRemoval = async remove => {
                            const { settleRunDataRemoval } = await import('@/deployments/targets/settleRunDataRemoval');
                            return settleRunDataRemoval(removal, host, context, remove, async accountId => {
                                const owner = params.readRuntimeRegistry?.()?.projectManagedServices;
                                if (!owner) throw new Error('Project service custody is unavailable');
                                await owner.stopWorkflowRunServices({ runId: removal.runId, requester: {
                                    serverId: host.serverId, accountId, machineId: host.machineId,
                                } });
                            });
                        };
                    }
                    if (admitted.input.credentialPrincipal.kind === 'account') {
                        const target = admitted.input.credentialPrincipal.target;
                        if (target.kind === 'hosted') return unavailable('deployment_target_role_unavailable');
                        admittedPurposeTarget = target;
                    }
                    else {
                        admittedTeamPrincipal = admitted.input.credentialPrincipal;
                        if (admitted.receipt) admittedPlatformOperation = { kind: 'platform_operation', deploymentId: admitted.receipt.deployment.id,
                            environmentId: admitted.receipt.deployment.environmentId, operationId: admitted.receipt.deployment.actionOperationId };
                        else if ('acceptedReceipt' in admitted && admitted.acceptedReceipt) admittedPlatformOperation = { kind: 'platform_operation',
                            deploymentId: admitted.acceptedReceipt.deploymentId, environmentId: admitted.acceptedReceipt.environmentId,
                            operationId: admitted.acceptedReceipt.operationId };
                    }
                    admittedPurposeRuntime = await host.readConnectedAccountPurposes?.() ?? undefined;
                    if (admittedTeamPrincipal && !admittedPurposeRuntime) return unavailable();
                    if (executionTarget === 'daemon' && params.ensureEnvironmentServices) {
                        managedWorkloads = createDeploymentTargetRoleWorkloadBindingForHost({ admission: admitted, host, context,
                            ensureEnvironmentServices: params.ensureEnvironmentServices,
                            readOwner: () => params.readRuntimeRegistry?.()?.projectManagedServices });
                    }
                    const runtime = admitted.executionEnvironment && admitted.workloadControl
                        ? { executionEnvironment: admitted.executionEnvironment, workloadControl: admitted.workloadControl } : undefined;
                    if (executionTarget === 'daemon' && admitted.receipt && (runtime || admitted.role === 'uploadDeploy'
                        && readHostReviewedChildOperationV1(context, formatQualifiedPluginActionId(identity), input.input))) {
                        const receipt = admitted.receipt;
                        deploymentSource = { identity: { environmentId: admitted.environment.environment.id, deploymentId: receipt.deployment.id },
                            admit: createDeploymentTargetRoleSourceAdmissionForHost({ ...admitted, receipt }, host, context),
                            onUploadPhase: context.invocationServices?.deploymentUploadPhase,
                            ...(runtime ? { createExecEnv: (source, signal, retainCleanup) => createDeploymentTargetRoleExecEnvironmentForHost({
                                admission: { ...admitted, receipt, ...runtime }, host, context, source, signal, retainCleanup,
                                readOwner: () => params.readRuntimeRegistry?.()?.projectManagedServices,
                            }) } : {}) };
                    }
                } catch (error) {
                    if (input.signal.aborted) throw error;
                    if (isPluginError(error)) throw error;
                    if (error instanceof Error && 'code' in error && typeof error.code === 'string') return unavailable(error.code);
                    throw error;
                }
                if (!input.isCurrent()) return unavailable('plugin_action_generation_retired');
            } else if (draftCredentialBinding && readInputPath(input.input, 'credentialPrincipal') !== undefined) {
                const unavailable = (code: string) => ({ status: 'unavailable' as const, code, message: code });
                const principal = DeploymentTargetCredentialPrincipalV1Schema.safeParse(readInputPath(input.input, 'credentialPrincipal'));
                const credentialRef = ConnectedAccountActionFormOwnOrTeamSelectionV1Schema.safeParse(readInputPath(input.input, 'credentialRef'));
                if (!principal.success || !credentialRef.success) return unavailable('deployment_invalid');
                const host = await params.readDeploymentTargetRoleAdmissionHost?.({ ...input.approvalContext, signal: input.signal });
                if (!host) return unavailable('deployment_target_role_unavailable');
                try {
                    const admitted = admitDeploymentTargetCredentialPrincipalForHost({
                        credentialPrincipal: principal.data, credentialRef: credentialRef.data,
                    }, host.credentialOwnerAccountId);
                    // The form Action and its backing read can have different consumer IDs.
                    if (admitted.purpose.purpose !== draftCredentialBinding.purpose) {
                        throw new PluginError({
                            code: 'deployment_access_denied',
                            failureCause: projectActionFailureCauseV1(
                                new Error('deployment_access_denied'), 'deployment.target.admission.purpose_authorization'),
                        });
                    }
                    if (admitted.kind === 'account') admittedPurposeTarget = admitted.target;
                    else admittedTeamPrincipal = admitted;
                    const root = input.approvalContext?.externalActionExecutionAuthorization?.binding;
                    const scopedBroker = root && readRestrictedDeploymentTeamPickerV1(root) && admitBrokeredPurpose;
                    if (!scopedBroker) admittedPurposeRuntime = await host.readConnectedAccountPurposes?.() ?? undefined;
                    if (admittedTeamPrincipal && !admittedPurposeRuntime && !scopedBroker) return unavailable('deployment_target_role_unavailable');
                } catch (error) {
                    if (input.signal.aborted) throw error;
                    if (isPluginError(error)) throw error;
                    if (error instanceof Error && 'code' in error && typeof error.code === 'string') return unavailable(error.code);
                    throw error;
                }
                if (!input.isCurrent()) return unavailable('plugin_action_generation_retired');
            }
            const runtime = params.readRuntimeRegistry?.() ?? { contributes: params.contributes };
            const inputTypeDeps = createRegistryInputTypeDeps(runtime);
            const context = {
                ...(input.approvalContext ?? {}),
                signal: input.signal,
                ...(input.sessionId ? { defaultSessionId: input.sessionId } : {}),
            };
            for (const field of resolveEffectiveInputFields({ inputHints: definition?.inputHints ?? undefined }, input.input)) {
                if (!field.inputType) continue;
                const value = readInputPath(input.input, field.path);
                if (value === undefined) continue;
                const selected = StrictJsonValueSchema.safeParse(value);
                if (!selected.success) return { status: 'invalid', code: 'input_type_value_invalid', message: 'Input value is invalid' };
                const type = 'hostType' in field.inputType ? undefined : await inputTypeDeps.resolveInputType(field.inputType, context);
                if (type === null) return { status: 'unavailable', code: 'input_type_unavailable', message: 'Input type is unavailable' };
                let options: readonly InputOption[] | undefined;
                if (type && readInputFieldOptionsConstraint(field, type).kind === 'dynamic') {
                    const pages: InputOption[] = [];
                    let cursor: string | undefined;
                    do {
                        const resolved = await resolveInputTypeOptions({ deps: inputTypeDeps, ctx: context, identity: field.inputType,
                            query: { draftInput: isRecord(input.input) ? input.input : undefined, fieldPath: field.path, ...(cursor === undefined ? {} : { cursor }) },
                            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                            readFailure: result => {
                                const parsed = ActionExecuteFailureSchema.safeParse(result);
                                return parsed.success ? parsed.data : null;
                            },
                        });
                        if (!resolved.ok) {
                            const details = StrictJsonValueSchema.safeParse(resolved.details);
                            return {
                                status: 'unavailable', code: resolved.errorCode, message: resolved.error,
                                ...(details.success || resolved.failureCause !== undefined ? { data: {
                                    ...(details.success ? { details: details.data } : {}),
                                    ...(resolved.failureCause === undefined ? {} : { failureCause: resolved.failureCause }),
                                } } : {}),
                            };
                        }
                        pages.push(...resolved.result);
                        cursor = resolved.nextCursor;
                        // A selected value may live beyond the first provider page. Stop once
                        // all selections are admitted; static field narrowing is applied below.
                        if (readInputFieldSelectedValues(field, selected.data).every(value =>
                            validateInputTypeValue(type, value, pages).status === 'valid')) break;
                    } while (cursor !== undefined);
                    options = pages;
                }
                const validation = validateInputFieldValue({ field, value: selected.data, type, options });
                if (validation.status !== 'valid') return describeInputFieldRefusal(field, validation);
                input.signal.throwIfAborted();
                if (!input.isCurrent()) return { status: 'unavailable', code: 'input_type_retired', message: 'Input invocation is retired' };
            }
            // Another person's Action spends that person's accounts, so it uses their own purpose owner.
            // Without their custody the installed owner stays in place and refuses its stored defaults.
            if (!admittedPurposeRuntime && input.exactPurposeBindingSubjectId === undefined && !input.brokeredGrant
                && contribution?.admittedTarget?.hostAccessRequests.some(({ request }) => request.capability === 'connectedAccounts')
                && !hasInstalledRuntimeAccountCustody(input.approvalContext?.machineAdmission,
                    input.approvalContext?.externalActionExecutionAuthorization)) {
                const host = await params.readDeploymentTargetRoleAdmissionHost?.({ ...input.approvalContext, signal: input.signal });
                admittedPurposeRuntime = await host?.readConnectedAccountPurposes?.() ?? undefined;
            }
            const admittedPurposeBindings = new Map<string, import('@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations').AdmittedRegistryConnectedAccountActionBinding>();
            const revalidation = await revalidateRegistryConnectedAccountActionFormInput({
                registry: params.contributes,
                qualifiedActionId: buildQualifiedPluginContributionKey(
                    createPluginContributionIdentity({
                        pluginId: input.pluginId,
                        localId: input.localId,
                    }),
                ),
                value: branchEffect?.input ?? input.input,
                ...(input.requesterAccountId !== undefined ? { requesterAccountId: input.requesterAccountId } : {}),
                ...(admittedPurposeTarget ? { admittedPurposeTarget } : {}),
                ...(admittedTeamPrincipal ? { admittedTeamPrincipal } : {}),
                ...(params.resolveOptionalAccess
                    ? { resolveOptionalAccess: params.resolveOptionalAccess }
                    : {}),
                ...((admittedPurposeRuntime ?? params.actionFormConnectedAccounts)
                    ? { actionFormConnectedAccounts: admittedPurposeRuntime ?? params.actionFormConnectedAccounts }
                    : {}),
                admittedBindings: admittedPurposeBindings,
                signal: input.signal,
                isCurrent: input.isCurrent,
            });
            if (revalidation) return revalidation;
            return admittedPurposeTarget || admittedTeamPrincipal || admittedPurposeRuntime || managedWorkloads || branchEffect || settleDataRemoval || admittedPurposeBindings.size > 0
                ? { status: 'admitted' as const,
                    ...(admittedPurposeTarget ? { connectedAccountPurposeTarget: admittedPurposeTarget } : {}),
                    ...(admittedTeamPrincipal ? { connectedAccountTeamPrincipal: admittedTeamPrincipal } : {}),
                    ...(admittedPurposeRuntime ? { connectedAccountPurposeRuntime: admittedPurposeRuntime } : {}),
                    ...(admittedPurposeBindings.size > 0 ? { connectedAccountPurposeBindings: admittedPurposeBindings } : {}),
                    ...(admittedPlatformOperation ? { connectedAccountPlatformOperation: admittedPlatformOperation } : {}),
                    ...(deploymentSource ? { deploymentSource } : {}),
                    ...(managedWorkloads ? { managedWorkloads } : {}),
                    ...(settleDataRemoval ? { settleDataRemoval } : {}),
                    ...(branchEffect ? { branchEffect } : {}) } : null;
        },
        bindConnectedAccountActionOperation: async (input) => {
            const actionFormConnectedAccounts = input.admittedPurposeRuntime ?? params.actionFormConnectedAccounts;
            const actionId = formatQualifiedPluginActionId({ pluginId: input.pluginId, localId: input.localId });
            const parent = readHostReviewedChildOperationV1(input.approvalContext, actionId, input.input)?.parent;
            const review = parent?.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID || parent?.actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID
                ? WorkflowTriggerFixedReadReviewV1Schema.safeParse(parent.input.fixedReadReview) : undefined;
            const expected = review?.success ? review.data.steps[1] : undefined;
            if (expected && (expected.actionId !== actionId || input.requesterAccountId !== expected.connectedAccount.ownerAccountId)) {
                throw new PluginError({ code: 'plugin_host_access_resource_not_selected' });
            }
            const selectedPurposes = input.approvalContext?.invocationServices?.connectedAccountPurposeBindingSelection;
            const captured = selectedPurposes ? captureConnectedAccountInvocationPurposeBinding({
                ...selectedPurposes, identity: { pluginId: input.pluginId, localId: input.localId },
                operationId: input.approvalContext?.externalActionExecutionAuthorization?.binding.requestId ?? input.correlationId,
                isCurrent: input.isCurrent,
            }) : undefined;
            const snapshot: Awaited<ReturnType<typeof resolveRegistryConnectedAccountActionPurposeBindingSnapshot>> = captured ? {
                purposes: captured.purposes, bindings: captured.purposeBindings.bindings,
                ...(captured.purposeBindings.teamResourceSelections ? { teamResourceSelections: captured.purposeBindings.teamResourceSelections } : {}),
            } : await resolveRegistryConnectedAccountActionPurposeBindingSnapshot({
                registry: params.contributes,
                qualifiedActionId: buildQualifiedPluginContributionKey(
                    createPluginContributionIdentity({
                        pluginId: input.pluginId,
                        localId: input.localId,
                    }),
                ),
                value: input.input,
                ...(input.requesterAccountId !== undefined ? { requesterAccountId: input.requesterAccountId } : {}),
                ...(input.admittedPurposeTarget ? { admittedPurposeTarget: input.admittedPurposeTarget } : {}),
                ...(input.admittedTeamPrincipal ? { admittedTeamPrincipal: input.admittedTeamPrincipal } : {}),
                ...(params.resolveOptionalAccess
                    ? { resolveOptionalAccess: params.resolveOptionalAccess }
                    : {}),
                ...(actionFormConnectedAccounts ? { actionFormConnectedAccounts } : {}),
                ...(input.admittedPurposeBindings ? { admittedBindings: input.admittedPurposeBindings } : {}),
                ...(expected ? { preserveSelectedAccountRefusal: true as const } : {}),
                ...(params.resolveAutomationEventHistoryGapSource
                    ? {
                        resolveAutomationEventHistoryGapSource:
                            params.resolveAutomationEventHistoryGapSource,
                    }
                    : {}),
                signal: input.signal,
                isCurrent: input.isCurrent,
            });
            if (expected) {
                const selected = requireReviewedFixedReadAccount(snapshot);
                if (!sameStrictJsonValue(expected.connectedAccount, selected)) {
                    throw new PluginError({ code: 'plugin_host_access_resource_not_selected' });
                }
            }
            if ('status' in snapshot) return snapshot;
            if (snapshot.purposes.length === 0) {
                return input.admittedPurposeRuntime
                    ? { connectedAccountsOwner: input.admittedPurposeRuntime.owner, dispose() {} } : null;
            }
            if (snapshot.teamResourceSelections?.length) {
                const [selected] = snapshot.teamResourceSelections;
                if (input.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId
                    && input.localId === GITHUB_EVENT_SETUP_ACTIONS_V1.deploymentReview
                    && selected?.selection.deliveryMode === 'brokered') {
                    // Placement is owned by the requested Machine. The local handler runs
                    // one separately admitted repository lookup on the credential custodian.
                    return { dispose() {} };
                }
                if (input.pluginId === GITHUB_BROKER_WATCHER_V1.service.pluginId
                    && input.localId === GITHUB_BROKER_WATCHER_V1.attemptActionId) {
                    const adapter = selected?.selection.deliveryMode === 'brokered' && selected.teamId !== null
                        ? params.bindAutomationEventWatcherRead?.({
                            caller: input.caller, selected: { ...selected, teamId: selected.teamId }, input: input.input,
                        })
                        : undefined;
                    return adapter ? { watcherHttpAdapter: adapter, dispose() {} }
                        : { status: 'unavailable' as const, code: 'plugin_connected_account_team_resource_unavailable',
                            message: 'The Team credential requires its current Automation Event watcher' };
                }
                let context = input.approvalContext;
                const action = { pluginId: input.pluginId, localId: input.localId };
                const actionId = formatQualifiedPluginActionId(action);
                if (context?.externalActionExecutionAuthorization?.binding.actionId === ACTION_INVOKE_ACTION_ID_V1
                    && !readHostAdmittedReviewedChildV1(context)) {
                    const reviewed = readHostReviewedChildOperationV1(context, actionId, input.input);
                    if (reviewed) {
                        // Spend the registry's existing exact Action admission; the
                        // issuer supplies its private signed child transport proof.
                        const projected = await invokeHostReviewedChildV1({ parent: reviewed.parent, context,
                            child: { action, role: 'action_invoke', input: input.input },
                            admittedReview: { action, role: 'action_invoke', surface: context.surface ?? 'plugin' },
                            execute: async (_input, childContext) => ({ context: childContext }) });
                        if ('context' in projected) context = projected.context;
                    }
                }
                const authorization = context?.externalActionExecutionAuthorization;
                const resolveRequestHeaders = createExternalActionRequesterServerRequestHeaders(context);
                const expectedRequesterAccountId = input.approvalContext?.runtimeAccountId;
                const admitPurpose = authorization && readRestrictedDeploymentTeamPickerV1(authorization.binding)
                    ? admitBrokeredPurpose : actionFormConnectedAccounts?.admitActionPurposeBindings;
                if (!admitPurpose || !authorization || !resolveRequestHeaders
                    || (expectedRequesterAccountId !== undefined && authorization.binding.accountId !== expectedRequesterAccountId)) {
                    return Object.freeze({ status: 'unavailable' as const, code: 'plugin_connected_account_team_resource_unavailable',
                        message: 'The selected shared credential requires an admitted Action' });
                }
                const admission = await admitPurpose({
                    subject: { kind: 'action_operation', operationId: authorization.binding.requestId,
                        actionId: formatQualifiedPluginActionId({ pluginId: input.pluginId, localId: input.localId }),
                        pluginVersion: input.pluginVersion, consumer: { pluginId: input.pluginId, localId: input.localId },
                        isCurrent: input.isCurrent },
                    purposes: snapshot.purposes, bindings: snapshot.bindings,
                    teamResourceSelections: snapshot.teamResourceSelections, signal: input.signal,
                    ...(snapshot.bindingSelections ? { bindingSelections: snapshot.bindingSelections } : {}),
                    ...(input.recordOperationCredentialUse ? { recordOperationCredentialUse: input.recordOperationCredentialUse } : {}),
                    resolveRequestHeaders,
                });
                if (admission.kind === 'brokered') return Object.freeze({ executeBrokeredAction: admission.execute, dispose() {} });
                return Object.freeze({ exactPurposeBindingSubjectId: admission.lease.subjectId,
                    ...(input.admittedPurposeRuntime ? { connectedAccountsOwner: input.admittedPurposeRuntime.owner } : {}),
                    dispose: () => admission.lease.dispose() });
            }
            if (!actionFormConnectedAccounts?.activatePurposeBindings) {
                return Object.freeze({
                    status: 'unavailable' as const,
                    code: 'plugin_action_form_connected_account_options_unavailable',
                    message: 'Connected Account operation binding is unavailable for this Action',
                });
            }
            if (snapshot.directMaterialOrigins?.length && !input.admittedPlatformOperation) {
                return Object.freeze({ status: 'unavailable' as const, code: 'deployment_target_role_unavailable',
                    message: 'The platform Action has no admitted Deployment receipt' });
            }
            const lease = actionFormConnectedAccounts.activatePurposeBindings({
                subject: {
                    ...(snapshot.directMaterialOrigins?.length && input.admittedPlatformOperation
                        ? input.admittedPlatformOperation : { kind: 'operation' as const, operationId: input.correlationId }),
                    consumer: {
                        pluginId: input.pluginId,
                        localId: input.localId,
                    },
                    isCurrent: input.isCurrent,
                },
                purposes: snapshot.purposes,
                bindings: snapshot.bindings,
                ...(snapshot.directMaterialOrigins ? { directMaterialOrigins: snapshot.directMaterialOrigins } : {}),
                ...(snapshot.bindingSelections ? { bindingSelections: snapshot.bindingSelections } : {}),
                ...(snapshot.accountSelections ? { accountSelections: snapshot.accountSelections } : {}),
                ...(input.recordOperationCredentialUse ? { recordOperationCredentialUse: input.recordOperationCredentialUse } : {}),
            });
            if (!input.isCurrent()) {
                lease.dispose();
                return Object.freeze({
                    status: 'unavailable' as const,
                    code: 'plugin_action_generation_retired',
                    message: 'The target Action is no longer current',
                });
            }
            return Object.freeze({
                exactPurposeBindingSubjectId: lease.subjectId,
                ...(input.admittedPurposeRuntime ? { connectedAccountsOwner: input.admittedPurposeRuntime.owner } : {}),
                dispose: () => lease.dispose(),
            });
        },
        ...(params.publishDocumentListener ? { publishDocumentListener: params.publishDocumentListener } : {}),
    } satisfies Parameters<typeof createTargetActionInvocationRegistry>[0];
    const invocations = createTargetActionInvocationRegistry(options);
    return {
        ...invocations,
        async readFixedReadConnectedAccount(request: Readonly<{
            read: Parameters<ReadWorkflowFixedReadConnectedAccountV1>[0];
            requesterAccountId: string;
            context: ActionExecutorContext;
            isCurrent: () => boolean;
            signal: AbortSignal;
        }>) {
            const { read, requesterAccountId, context, isCurrent, signal } = request;
            const runtime = hasInstalledRuntimeAccountCustody(context.machineAdmission, context.externalActionExecutionAuthorization)
                ? params.actionFormConnectedAccounts
                : await (await params.readDeploymentTargetRoleAdmissionHost?.(context))?.readConnectedAccountPurposes?.();
            const identity = parseQualifiedPluginActionId(read.actionId);
            if (!runtime || !identity) throw new PluginError({ code: 'plugin_host_access_resource_not_selected' });
            return requireReviewedFixedReadAccount(await resolveRegistryConnectedAccountActionPurposeBindingSnapshot({
                registry: params.contributes, qualifiedActionId: buildQualifiedPluginContributionKey(identity),
                value: read.input, requesterAccountId,
                actionFormConnectedAccounts: runtime, resolveOptionalAccess: params.resolveOptionalAccess,
                preserveSelectedAccountRefusal: true, isCurrent, signal,
            }));
        },
        async readCurrentGithubPreviewSource(input: Readonly<{
            caller: AutomationEventActionHttpCallerV1;
            definition: AutomationEventSourceDefinitionV1;
            previewEnvironmentId: string;
            pullRequest: Readonly<{ id: string; number: number }>;
            context: ActionExecutorContext;
            signal: AbortSignal;
        }>): Promise<ScmHostingPullRequestLifecycleV1 | null> {
            const { service, attemptActionId: localId } = GITHUB_BROKER_WATCHER_V1;
            const { caller, context, definition, signal } = input;
            const pluginId = service.pluginId;
            const refuse = (code: string): never => {
                throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
            };
            signal.throwIfAborted();
            if (params.executionRealm === 'account' || caller.pluginId !== pluginId) return refuse('credential_scope_denied');
            const action = resolveCatalogAction(pluginId, localId);
            const registration = readActions().find(candidate => candidate.pluginId === pluginId && candidate.localId === localId);
            if (!action || !registration) return refuse('plugin_action_handler_missing');
            if (registration.occurrenceId !== caller.occurrenceId) return refuse('plugin_action_generation_retired');
            const isCurrent = () => {
                const materialization = params.resolveCurrentPluginMaterializationRef?.(pluginId);
                return !signal.aborted && params.readCurrentPluginOccurrenceId?.(pluginId) === caller.occurrenceId
                    && !!materialization && arePluginMachineMaterializationRefsEqual(materialization, caller.materialization);
            };
            const cleanups: (() => void | Promise<void>)[] = [];
            try {
                const { prepareGithubPreviewSourceRead } = await import('@happier-dev/plugins-scm-github/daemon');
                const source = prepareGithubPreviewSourceRead(definition);
                signal.throwIfAborted();
                if (!isCurrent()) return refuse('plugin_action_generation_retired');
                const bound = await params.resolveHostBinding(action, {
                    surface: 'background', hostAccessRequests: registration.definition.hostAccessRequests ?? [], signal,
                });
                signal.throwIfAborted();
                if (!isCurrent()) return refuse('plugin_action_generation_retired');
                if (!bound) return refuse('plugin_action_authorization_unavailable');
                const correlationId = caller.requesterOperation?.requestId ?? crypto.randomUUID();
                let effectBinding: Pick<Parameters<typeof options.createServices>[1], 'watcherHttpAdapter' | 'exactPurposeBindingSubjectId' | 'connectedAccountsOwner'>;
                if ('teamId' in source.credentialRef && source.credentialRef.selection.deliveryMode === 'brokered') {
                    const read = params.bindPreviewSourceRead?.({ caller, definition, previewEnvironmentId: input.previewEnvironmentId,
                        pullRequest: input.pullRequest });
                    if (!read) return refuse('credential_scope_denied');
                    cleanups.push(() => read.dispose());
                    effectBinding = { watcherHttpAdapter: read.adapter };
                } else {
                    const authorization = context.externalActionExecutionAuthorization;
                    const requesterHost = authorization && await params.readDeploymentTargetRoleAdmissionHost?.(context);
                    const admittedPurposeRuntime = requesterHost && await requesterHost.readConnectedAccountPurposes?.(cleanup => {
                        cleanups.push(() => cleanup.dispose());
                    });
                    if (authorization && !admittedPurposeRuntime) return refuse('credential_scope_denied');
                    const purpose = await options.bindConnectedAccountActionOperation({
                        pluginId, localId, pluginVersion: registration.pluginVersion,
                        input: { definitions: [definition], credentialRef: source.credentialRef },
                        correlationId, signal, isCurrent,
                        ...(admittedPurposeRuntime ? { admittedPurposeRuntime } : {}),
                    });
                    if (purpose && 'status' in purpose) return refuse(purpose.code);
                    if (purpose) cleanups.push(() => purpose.dispose());
                    if (!purpose || !('exactPurposeBindingSubjectId' in purpose) || !purpose.exactPurposeBindingSubjectId) return refuse('github_credential_unavailable');
                    effectBinding = { exactPurposeBindingSubjectId: purpose.exactPurposeBindingSubjectId,
                        ...('connectedAccountsOwner' in purpose && purpose.connectedAccountsOwner ? { connectedAccountsOwner: purpose.connectedAccountsOwner } : {}) };
                }
                signal.throwIfAborted();
                if (!isCurrent()) return refuse('plugin_action_generation_retired');
                const plugin = { id: pluginId, version: registration.pluginVersion };
                const services = options.createServices({
                    plugin, contribution: { id: localId, qualifiedId: action.qualifiedId },
                    occurrenceId: registration.occurrenceId, sourceCustody: registration.sourceCustody,
                    correlationId, surface: 'background', signal, isOccurrenceCurrent: isCurrent,
                }, { ...bound.serviceBinding, ...effectBinding });
                return await source.read({ plugin, requestId: correlationId, invokedAtMs: Date.now(), signal, services }, input.pullRequest);
            } catch (error) {
                if (isPluginError(error)) {
                    throw createActionExecuteFailureError({ ok: false, errorCode: error.code, error: error.code,
                        ...(error.data.failureCause ? { details: { failureCause: error.data.failureCause } } : {}) });
                }
                throw error;
            } finally {
                for (const cleanup of cleanups.reverse()) {
                    try { await cleanup(); }
                    catch { logger.debug('Could not release a finite Preview Source binding'); }
                }
            }
        },
        async writeManagedGithubRepositoryHook(input: Readonly<{
            request: Exclude<ManagedPluginWebhookRequestV1, { kind: 'subscribeSep3415' | 'unsubscribeSep3415' }>;
            source: NonNullable<ReturnType<typeof readGithubManagedRepositoryHookSource>>;
            event: 'push' | 'pull_request';
            machineId: string;
            signal: AbortSignal;
        }>): Promise<ManagedPluginWebhookResultV1> {
            const unavailable = { kind: 'unavailable', code: 'target_unavailable' } as const;
            if (params.executionRealm === 'account') return unavailable;
            const { pluginId, repository: localId } = GITHUB_EVENT_SETUP_ACTIONS_V1;
            const { request, signal, source } = input;
            await params.prepareInvocationServices?.({ pluginId, localId });
            const action = resolveCatalogAction(pluginId, localId);
            const registration = readActions().find(candidate => candidate.pluginId === pluginId && candidate.localId === localId);
            const materialization = params.resolveCurrentPluginMaterializationRef?.(pluginId);
            if (!action || !registration || !materialization || materialization.machineId !== input.machineId
                || materialization.materializationId !== request.materializationId) return unavailable;
            const isCurrent = () => !signal.aborted && params.readCurrentPluginOccurrenceId?.(pluginId) === registration.occurrenceId;
            const bound = await params.resolveHostBinding(action, {
                surface: 'plugin', hostAccessRequests: registration.definition.hostAccessRequests ?? [], signal,
            });
            // Reuse the repository Action's exact purpose selection and configured HTTP port.
            // Neither the Action input nor its execution receives the Home signing verifier.
            const selectedInput = { repository: source.repositoryId, credentialRef: source.credentialRef };
            const bindPurpose: NonNullable<Parameters<typeof createTargetActionInvocationRegistry>[0]['bindConnectedAccountActionOperation']> = options.bindConnectedAccountActionOperation;
            const purpose = await bindPurpose({
                pluginId, localId, pluginVersion: registration.pluginVersion, input: selectedInput,
                correlationId: request.operationId, signal, isCurrent,
            });
            if (purpose && 'status' in purpose) return { kind: 'unavailable', code: purpose.code };
            if (!purpose?.exactPurposeBindingSubjectId) {
                purpose?.dispose();
                return { kind: 'unavailable', code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired };
            }
            const diagnostic = { pluginId, occurrenceId: registration.occurrenceId, correlationId: request.operationId };
            try {
                if (!bound || !isCurrent()) return unavailable;
                const { writeGithubManagedRepositoryWebhook } = await import('@happier-dev/plugins-scm-github/managed-repository-webhook');
                if (!isCurrent()) return unavailable;
                if (request.kind === 'register') {
                    params.beginDiagnosticScope?.(diagnostic, signal, { signingSecret: request.signingSecret }, ['signingSecret']);
                }
                const services = options.createServices({
                    plugin: { id: pluginId, version: registration.pluginVersion },
                    contribution: { id: localId, qualifiedId: action.qualifiedId },
                    occurrenceId: registration.occurrenceId, sourceCustody: registration.sourceCustody,
                    correlationId: request.operationId, surface: 'plugin', signal, isOccurrenceCurrent: () => !signal.aborted,
                }, { ...bound.serviceBinding, exactPurposeBindingSubjectId: purpose.exactPurposeBindingSubjectId });
                return await writeGithubManagedRepositoryWebhook({
                    plugin: { id: pluginId, version: registration.pluginVersion }, requestId: request.operationId,
                    invokedAtMs: Date.now(), signal, services,
                }, request.kind === 'register'
                    ? { kind: 'register', ...source, publicUrl: request.publicUrl,
                        signingSecret: request.signingSecret, includePullRequests: input.event === 'pull_request' }
                    : { kind: request.kind, ...source, hookId: request.hookId });
            } finally {
                purpose.dispose();
                if (request.kind === 'register') params.completeDiagnosticScope?.(diagnostic);
            }
        },
    };
}
