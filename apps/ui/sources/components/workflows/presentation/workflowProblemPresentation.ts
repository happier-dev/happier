import { isScmActionIdV1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { ScmOperationErrorCodeSchema } from '@happier-dev/protocol/scm';

import { isTeamAuthenticationFailureCode, presentTeamAuthenticationFailure, presentTeamEntryUnavailableReason } from '@/components/teams/entry/teamAuthenticationFailure';
import type { WorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { describeRecordedReadingCode } from '@/components/experiments/experimentReadingProblem';
import { AUTOMATIC_DEPLOYMENT_ENVIRONMENT_OWNER_CHANGED_MESSAGE_V1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import {
    WORKFLOW_API_TOKEN_REMOTE_SESSION_REQUIRES_LEAD_V1,
    WORKFLOW_ENCRYPTED_REMOTE_SESSION_REQUIRES_OWN_LEAD_V1,
} from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { readRoleLeftOutV1 } from '@happier-dev/protocol/prompts/roles/roleLeftOutV1';
import { PQ_ACCOUNT_FOREIGN_MACHINE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell/address';
import { DEMO_UNAVAILABLE, isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { WORKFLOW_WORK_CAPACITY_RAISE_REFUSED_V1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { AutomationReplyHandoffBlockedCodeV1Schema } from '@happier-dev/protocol/automations/event';
import { WORKFLOW_STEP_STOPPED_BY_PERSON,
    readWorkflowOperationProblemCopyV1,
    SESSION_TRIGGER_PROJECT_MISMATCH,
    WORKFLOW_CODE_TIMEOUT_PHASE_V1,
    WORKFLOW_RUN_MACHINE_ENDED_V1,
    WORKFLOW_RUN_REQUESTER_MACHINE_ACCESS_REDUCED_V1,
    WORKFLOW_OPERATION_PROBLEM_COPY_V1,
    WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1,
    WORKFLOW_TEST_EVENT_VALUE_MISSING,
    WORKFLOW_TESTS_FAILED,
    isWorkflowNotSetUpCodeV1,
    readWorkflowProjectFilesCopyProblemCopyV1,
    type WorkflowOperationErrorCodeV1,
    type WorkflowProgressEnvelopeV1,
    type WorkflowTargetUnavailableDetailsV1,
    type WorkflowTargetUnavailableReasonV1,
    type WorkflowReasonDetailsV1,
    type WorkflowRunSummaryV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';
import { PROFILE_UPGRADE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowTargetUnavailableReasonV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { listWorkflowActionInputIssueFieldsV1 } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import type { WorkflowDefinitionContentUnavailableReasonV1, WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { MachinePoolResolveResultV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import type { ManagedWorkspaceTargetRequired } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { RoleEngineUnavailableDisplayV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';

import type { PluginUiActionFailurePresentationV1, PluginUiActionFailureV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { TranslationKeyNoParams } from '@/text/i18n';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import { isAutomationApiErrorCode } from '@/sync/api/automations/automationApiError';
import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { isWorkflowOperationErrorCode, WORKFLOW_TRIGGER_PROJECT_REQUIRED, WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import { formatWorkflowFieldLabel } from './workflowValuePresentation';
import { describeSavedContentAuthorshipRefusal, readMachineAvailabilityReason, resolveMachineShareRefusalCopy, resolveRequesterAccountMaterialCauseCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import type { TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { isWorkflowConversationAgentIssueV1, WorkflowValidationIssueV1Schema, type WorkflowValidationIssue } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import { DiscussionErrorCodeV1Schema } from '@happier-dev/protocol/discussions/api';
import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { formatExactTurnAutomationError, readWorkflowAuthorizationProblemCopy } from '@/components/automations/automationErrorFormatting';
import { ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionHttpError';
import { ExecutionRunStartFailureDetailsV1Schema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { presentMissingPresetSecret, presentSavedCheckoutRefusal } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { ReviewReviewerOutcomeV1Schema } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import { readAcpDefinitionDisplayIdV1 } from '@happier-dev/protocol/registries/registrySourcesV1';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { PendingActivationFailureDetailsV1Schema, PendingActivationRuntimeFailureReasonV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { presentPoolWithoutAccount, presentSessionActivationFailure, presentSessionStartupFailureCause } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { isActionApprovalDeclinedErrorCode, isActionExecuteFailure, isActionTurnedOffErrorCode, SAVED_CONTENT_AUTHORSHIP_REQUIRED } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatApprovalDecisionFailureLabel } from '@/components/approvals/approvalStatusLabel';
import { readOtherPersonRefusalForViewV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readWorkflowStepRefusedNameV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { isSessionAttentionResponseActionId } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKFLOW_TRIGGER_PREVIEW_SOURCE_PHASE_V1, WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { leveledSettingTitle } from '@/components/settings/levels/leveledSettingStartWords';
import { describeLeveledSettingPlace, isOwnLeveledSettingSource } from '@/components/settings/levels/leveledSettingWords';
import { describeMachinePoolUnavailable } from '@/components/machines/pools/machinePoolRowPresentation';
import { describeManagedCreationFailureCode } from '@/components/settings/machines/managed/managedCreationPresentation';
import {
    describeActionExecutionPrerequisite, describeConnectedAccountPoolRefusal, describeNotificationAttachmentRefusal, describeQuestionAnswerRefusal, isHomeUnreachableFailureCode, isMachineUnreachableFailureCode,
    describeTaskActionRefusal, presentActionExecutionFailure, resolveActionExecutionFailureMessage,
} from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

/**
 * The one place a Workflow failure becomes something a person can read.
 *
 * `workflowActionError.ts` preserves the closed Protocol code precisely so a
 * surface does not have to match prose — but preserving it only helps if
 * something turns it into copy. Every workflow surface (library, editor, Run
 * detail, availability gate) read that error and either dropped the code for
 * one generic sentence or leaked the server's internal reason, so the same
 * failure said four different things depending on where it landed.
 *
 * Two rules are structural rather than stylistic:
 *
 * 1. **Nothing here decides a failure.** The code always comes from the Action
 *    owner; this module only describes it, and an unrecognized transport
 *    failure stays generic rather than being coerced into a workflow code the
 *    owner never reported.
 * 2. **No surface string-matches on its own.** Adding a branch on a reason code
 *    anywhere else is a second mapping, which is the drift this replaces.
 */

export type WorkflowProblemRepair = 'retry' | 'refresh' | 'settings' | 'agent_setup' | 'none';

type WorkflowProblemCode = WorkflowOperationErrorCodeV1 | typeof WORKFLOW_TEST_EVENT_VALUE_MISSING | typeof WORKFLOW_RUN_MACHINE_ENDED_V1
    | typeof SESSION_TRIGGER_PROJECT_MISMATCH
    | keyof typeof WORKFLOW_REMOTE_SESSION_START_REFUSAL_COPY;

export type WorkflowProblemPresentation = Readonly<{
    /** Only an owner-reported missing definition uses the missing-link recovery. */
    missingDefinition?: true;
    /** The known Workflow Protocol code, or `null` for other failures. */
    code: WorkflowProblemCode | typeof DEMO_UNAVAILABLE | null;
    technicalDetails?: readonly TechnicalDetailsLine[];
    title: string;
    /** Localized copy, or the preflight refusal naming the exact Workflow step. */
    message: string;
    repair: WorkflowProblemRepair;
    startRecovery?: 'choose_own_machine';
    inputField?: string;
    declinedByAccountId?: string;
    approval?: Readonly<{ artifactId: string; serverId: string }>;
    /** The Agent the Run's computer didn't have; the Run's page names it with that computer. */
    missingAgentId?: string;
    /** A refused start's way to the computer it concerns, or to the Run that computer works for, for whoever draws the refusal. */
    machineLink?: Readonly<{ label: string; target: Readonly<{ serverId: string; machineId: string } | { serverId: string; runId: string }>; page?: 'agents'; agentId?: string }>;
    /** Already-translated label, or `null` when nothing the person presses helps. */
    repairLabel: string | null;
    /**
     * Whether this interrupts what the person just did, or reports something
     * they are waiting on. It drives the live-region role, so a wait does not
     * assertively interrupt a screen reader.
     */
    accessibilitySemantics: 'alert' | 'status';
}>;

/** What a preset without a free computer says: the Run its computer works for, which may still wait for that computer. */
export type WorkflowPresetBusyDetails = Readonly<{ serverId?: string; run?: Readonly<{ id: string; title: string; exists: boolean }> }>;
/** Why a refused computer wasn't made, where the App knows more than its code. */
export type WorkflowComputerRefusalDetails = Readonly<{
    startsWithoutAccountKey?: true;
    machine?: Readonly<{ serverId: string; machineId: string }>;
}>;

type WorkflowProblemShape = Readonly<{
    titleKey?: TranslationKeyNoParams;
    messageKey: TranslationKeyNoParams;
    repair: WorkflowProblemRepair;
    accessibilitySemantics: 'alert' | 'status';
}>;

/**
 * The complete closed vocabulary. It is a record rather than a switch so a
 * Protocol addition fails to compile here — at the one owner — instead of
 * silently reaching four screens as the generic sentence.
 *
 * Codes share copy only where the person's situation and repair are genuinely
 * identical: a missing reference and an out-of-scope reference are both "this
 * definition needs repair before it can run", and a conversation that is gone
 * and one that cannot be continued both mean the same thing to the reader.
 */
const WORKFLOW_PROBLEM_SHAPES = {
    approval_required: { titleKey: 'notifications.activity.permissionFallbackBody', repair: 'none', accessibilitySemantics: 'alert' },
    not_authenticated: { repair: 'none', accessibilitySemantics: 'alert' },
    admission_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    invalid_token: { repair: 'none', accessibilitySemantics: 'alert' },
    access_denied: { repair: 'none', accessibilitySemantics: 'alert' },
    machine_reach_denied: { repair: 'none', accessibilitySemantics: 'alert' },
    approval_stale: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_requester_confirmation_required: { repair: 'none', accessibilitySemantics: 'alert' },
    subtree_denied: { repair: 'none', accessibilitySemantics: 'alert' },
    role_target_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    role_policy_unenforceable: { repair: 'none', accessibilitySemantics: 'alert' },
    review_fix_requires_workspace_writes: { repair: 'none', accessibilitySemantics: 'alert' },
    role_runs_as_mismatch: { repair: 'none', accessibilitySemantics: 'alert' },
    policy_denied_field: { repair: 'none', accessibilitySemantics: 'alert' },
    permission_exceeds_ceiling: { repair: 'none', accessibilitySemantics: 'alert' },
    work_depth_exceeded: { repair: 'none', accessibilitySemantics: 'alert' },
    work_capacity_exhausted: { repair: 'retry', accessibilitySemantics: 'status' },
    definition_exceeds_authority: { repair: 'none', accessibilitySemantics: 'alert' },
    invalid_input: { repair: 'none', accessibilitySemantics: 'alert' },
    missing_reference: { repair: 'none', accessibilitySemantics: 'alert' },
    invalid_reference_scope: { repair: 'none', accessibilitySemantics: 'alert' },
    target_unavailable: { repair: 'retry', accessibilitySemantics: 'alert' },
    github_webhook_home_unreachable: { repair: 'none', accessibilitySemantics: 'alert' },
    mcp_webhook_home_unreachable: { repair: 'none', accessibilitySemantics: 'alert' },
    mcp_webhook_subscription_forbidden: { repair: 'none', accessibilitySemantics: 'alert' },
    mcp_webhook_setup_failed: { repair: 'none', accessibilitySemantics: 'alert' },
    run_not_found: { titleKey: 'workflows.problem.notFoundTitle', repair: 'none', accessibilitySemantics: 'alert' },
    run_access_denied: { repair: 'none', accessibilitySemantics: 'alert' },
    visible_team_not_granted: { repair: 'none', accessibilitySemantics: 'alert' },
    currentness_conflict: { repair: 'refresh', accessibilitySemantics: 'alert' },
    event_watcher_not_current: { repair: 'none', accessibilitySemantics: 'alert' },
    event_watcher_not_owned: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_input_too_large: { repair: 'none', accessibilitySemantics: 'alert' },
    // A stop that cannot yet be proven is a wait, not a rejection — and no
    // acknowledgement anywhere may bypass it, so the copy has to say what is
    // being waited on rather than name the condition.
    workflow_outcome_unresolved: { repair: 'refresh', accessibilitySemantics: 'status' },
    workflow_http_error: { repair: 'retry', accessibilitySemantics: 'alert' },
    workflow_interaction_capacity_exceeded: { repair: 'retry', accessibilitySemantics: 'status' },
    workflow_conversation_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    pull_request_head_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    continuation_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    review_reviewer_retry_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_workspace_restore_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_workspace_restore_failed: { repair: 'retry', accessibilitySemantics: 'alert' },
    workflow_step_preparation_failed: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_wait_self_dependency: { repair: 'none', accessibilitySemantics: 'alert' },
    ineligible_state: { repair: 'refresh', accessibilitySemantics: 'status' },
    custody_pending: { repair: 'refresh', accessibilitySemantics: 'status' },
    requester_custody_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    requester_account_material_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    computer_owner_encryption_disabled: { repair: 'none', accessibilitySemantics: 'alert' },
    installation_key_unbound: { repair: 'none', accessibilitySemantics: 'alert' },
    installation_key_mismatch: { repair: 'none', accessibilitySemantics: 'alert' },
    recipient_key_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    recipient_changed: { repair: 'none', accessibilitySemantics: 'alert' },
    // The Account-content owner already has this sentence; a second one here
    // would be the same concept said two ways.
    content_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    history_not_readable: { titleKey: 'workflows.readState.historyTitle', repair: 'none', accessibilitySemantics: 'status' },
    encryption_setup_required: { titleKey: 'workflows.readState.encryptionTitle', repair: 'settings', accessibilitySemantics: 'alert' },
    waiting_for_keys: { titleKey: 'workflows.readState.keysTitle', repair: 'retry', accessibilitySemantics: 'status' },
    storage_unavailable: { titleKey: 'workflows.readState.storageTitle', repair: 'retry', accessibilitySemantics: 'alert' },
    placement_requires_session_machine: { repair: 'none', accessibilitySemantics: 'alert' },
    placement_cannot_read_private_session_preset: { repair: 'none', accessibilitySemantics: 'alert' },
    placement_cannot_create_deployment_environment: { repair: 'none', accessibilitySemantics: 'alert' },
    placement_requires_own_computer: { repair: 'none', accessibilitySemantics: 'alert' },
    placement_cannot_use_provider: { repair: 'none', accessibilitySemantics: 'alert' },
    placement_cannot_open_setup_secrets: { repair: 'none', accessibilitySemantics: 'alert' },
    placement_cannot_install_setup_apps: { repair: 'none', accessibilitySemantics: 'alert' },
    source_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    project_files_clone_source_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    automation_rearm_required: { repair: 'retry', accessibilitySemantics: 'alert' },
    terms_acceptance_required: { repair: 'none', accessibilitySemantics: 'alert' },
    automation_controller_online_required: { repair: 'retry', accessibilitySemantics: 'alert' },
    automation_not_turned_off: { repair: 'retry', accessibilitySemantics: 'alert' },
    automation_installed_app_required: { repair: 'none', accessibilitySemantics: 'alert' },
    automation_broker_changed: { repair: 'none', accessibilitySemantics: 'alert' },
    automation_broker_unavailable: { repair: 'retry', accessibilitySemantics: 'alert' },
    automation_broker_not_set_up: { repair: 'none', accessibilitySemantics: 'alert' },
    broker_operation_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    placement_preset_managed_by_other_member: { repair: 'none', accessibilitySemantics: 'alert' },
    home_not_guest_reachable: { repair: 'none', accessibilitySemantics: 'alert' },
    home_sign_in_address_missing: { repair: 'none', accessibilitySemantics: 'alert' },
    automation_hosted_escrow_not_enabled: { repair: 'none', accessibilitySemantics: 'alert' },
    automation_hosted_escrow_unavailable: { repair: 'retry', accessibilitySemantics: 'alert' },
    automation_hosted_escrow_not_supported: { repair: 'none', accessibilitySemantics: 'alert' },
    hosted_sql_concurrency_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_not_set_up: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_tests_failed: { repair: 'none', accessibilitySemantics: 'alert' },
    browser_check_not_met: { repair: 'none', accessibilitySemantics: 'alert' },
    // A test that wasn't set up: the Run page names what is missing and already offers another Run.
    browser_request_rules_unsupported: { repair: 'none', accessibilitySemantics: 'alert' },
    browser_request_unanswered: { repair: 'none', accessibilitySemantics: 'alert' },
    test_inbox_invalid_pattern: { repair: 'none', accessibilitySemantics: 'alert' },
    project_environment_binding_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    test_inbox_service_missing: { repair: 'none', accessibilitySemantics: 'alert' },
    test_inbox_service_unavailable: { repair: 'none', accessibilitySemantics: 'alert' },
    legacy_conversion_unsupported: { repair: 'none', accessibilitySemantics: 'alert' },
    native_goal_owner: { repair: 'none', accessibilitySemantics: 'alert' },
    session_already_started: { repair: 'none', accessibilitySemantics: 'alert' },
    bot_paused: { repair: 'none', accessibilitySemantics: 'alert' },
    pull_request_link_required: { repair: 'none', accessibilitySemantics: 'alert' },
    present_user_required: { repair: 'none', accessibilitySemantics: 'alert' },
    workflow_seed_cut_invalid: { repair: 'none', accessibilitySemantics: 'alert' },
    feature_disabled: { repair: 'none', accessibilitySemantics: 'status' },
} as const satisfies Readonly<Record<WorkflowOperationErrorCodeV1, Omit<WorkflowProblemShape, 'messageKey'>>>;

function workflowProblemShape(code: WorkflowOperationErrorCodeV1): WorkflowProblemShape {
    return { ...WORKFLOW_PROBLEM_SHAPES[code],
        // A test says what its outcome means for the app, not which part of the machinery reported it.
        messageKey: isWorkflowNotSetUpCodeV1(code) ? 'workflowSuites.problem.notSetUp'
            : code === WORKFLOW_TESTS_FAILED ? 'workflowSuites.problem.testsFailed' : WORKFLOW_OPERATION_PROBLEM_COPY_V1[code].key };
}

const UNAVAILABLE_TARGET = workflowProblemShape('target_unavailable');

const WORKFLOW_CONTENT_REASON_KEYS = {
    history_not_readable: 'workflows.contentReasons.historyNotReadable',
    invalid_header: 'workflows.contentReasons.invalidHeader',
    revision_mismatch: 'workflows.contentReasons.revisionMismatch',
    missing_body: 'workflows.contentReasons.missingBody',
    invalid_body: 'workflows.contentReasons.invalidBody',
    not_found: 'workflows.contentReasons.notFound',
} as const satisfies Readonly<Record<WorkflowDefinitionContentUnavailableReasonV1, TranslationKeyNoParams>>;

const WORKFLOW_TARGET_REASON_SHAPES = {
    // Host diagnostics refine the formerly bare target refusal. Retain its
    // existing presentation while keeping the finite consumer exhaustive.
    requester_projection_unavailable: UNAVAILABLE_TARGET,
    agent_start_context_unavailable: UNAVAILABLE_TARGET,
    caller_session_unavailable: UNAVAILABLE_TARGET,
    caller_run_unavailable: UNAVAILABLE_TARGET,
    caller_witness_invalid: UNAVAILABLE_TARGET,
    caller_depth_unavailable: UNAVAILABLE_TARGET,
    caller_machine_unavailable: UNAVAILABLE_TARGET,
    caller_workspace_unavailable: UNAVAILABLE_TARGET,
    caller_agent_unavailable: UNAVAILABLE_TARGET,
    caller_permission_unavailable: UNAVAILABLE_TARGET,
    role_source_incomplete: UNAVAILABLE_TARGET,
    role_overrides_unavailable: UNAVAILABLE_TARGET,
    spawn_policy_invalid: UNAVAILABLE_TARGET,
    materialization_owner_unavailable: { messageKey: 'workflows.problem.preExecution.materializationUnavailable', repair: 'retry' },
    run_admission_unavailable: UNAVAILABLE_TARGET,
    target_binding_mismatch: UNAVAILABLE_TARGET,
    publisher_machine_unavailable: UNAVAILABLE_TARGET,
    requester_runtime_unavailable: UNAVAILABLE_TARGET,
    credentialed_factory_failed: UNAVAILABLE_TARGET,
    profile_unavailable: { repair: 'none' },
    engine_unavailable: { repair: 'none' },
    machine_check_failed: { messageKey: 'workflows.problem.preExecution.machineCheckFailed', repair: 'retry' },
    agent_probe_failed: { messageKey: 'workflows.problem.preExecution.agentProbeFailed', repair: 'retry' },
    agent_not_installed: { messageKey: 'machineAgents.notInstalled', repair: 'none' },
    platform_unsupported: { messageKey: 'machineAgents.unsupportedOs', repair: 'none' },
    dependency_not_installed: { messageKey: 'machineAgents.blockSetUpToStart', repair: 'none' },
    session_unavailable: { messageKey: 'workflows.problem.conversationChecks.session_unavailable', repair: 'none' },
    action_unavailable: { messageKey: 'workflows.problem.preExecution.actionUnavailable', repair: 'none' },
    selection_unavailable: { repair: 'none' },
    session_creation_unavailable: { messageKey: 'workflows.problem.preExecution.sessionCreationUnavailable', repair: 'none' },
    detached_execution_unavailable: { messageKey: 'workflows.problem.preExecution.detachedExecutionUnavailable', repair: 'none' },
    workspace_unavailable: { messageKey: 'workflows.problem.workspaceUnavailable', repair: 'none' },
    team_key_own_start_only: { messageKey: 'session.startFailure.teamCredentialBinding.ownStartRequired', repair: 'none' },
    workspace_conflict: { repair: UNAVAILABLE_TARGET.repair },
    workflow_in_place_not_available: { repair: UNAVAILABLE_TARGET.repair },
} as const satisfies Readonly<Record<WorkflowTargetUnavailableReasonV1, Pick<WorkflowProblemShape, 'repair'> & Partial<Pick<WorkflowProblemShape, 'messageKey'>>>>;

export function formatWorkflowDefinitionContentUnavailableReason(reason: WorkflowDefinitionContentUnavailableReasonV1): string {
    return t(WORKFLOW_CONTENT_REASON_KEYS[reason]);
}

type WorkflowDefinitionLibraryTitleSource = Readonly<{
    metadata: WorkflowDefinitionMetadataV1 | null;
    definitionId?: string;
    contentUnavailableReason?: WorkflowDefinitionContentUnavailableReasonV1;
}>;

/** The title admitted from the header, if one could be read. */
export function readWorkflowDefinitionLibraryTitle(definition: WorkflowDefinitionLibraryTitleSource): string | null {
    if (definition.contentUnavailableReason === 'history_not_readable'
        && (!definition.metadata || definition.metadata.title === definition.definitionId)) {
        return null;
    }
    return definition.metadata?.title ?? null;
}

export function formatWorkflowDefinitionLibraryTitle(definition: WorkflowDefinitionLibraryTitleSource): string {
    return readWorkflowDefinitionLibraryTitle(definition) ?? t(definition.contentUnavailableReason === 'history_not_readable'
        ? 'workflows.readState.historyTitle' : 'common.unavailable');
}

function repairLabelFor(repair: WorkflowProblemRepair): string | null {
    if (repair === 'retry') return t('workflows.retry');
    if (repair === 'refresh') return t('common.refresh');
    if (repair === 'settings') return t('workflows.readState.openSettings');
    if (repair === 'agent_setup') return t('machineAgents.setUp');
    return null;
}

function present(
    code: WorkflowProblemCode | null,
    shape: WorkflowProblemShape,
): WorkflowProblemPresentation {
    return {
        code,
        title: shape.titleKey ? t(shape.titleKey) : code === 'content_unavailable' ? t('common.unavailable') : shape.accessibilitySemantics === 'status'
            ? t('workflows.problem.waitingTitle')
            : t('workflows.problem.title'),
        message: t(shape.messageKey),
        repair: shape.repair,
        repairLabel: repairLabelFor(shape.repair),
        accessibilitySemantics: shape.accessibilitySemantics,
    };
}

const GENERIC_SHAPE: WorkflowProblemShape = {
    messageKey: 'workflows.problem.generic',
    repair: 'retry',
    accessibilitySemantics: 'alert',
};

/** A saved Data View schedule's own editor has no Refresh or Renew control, so these say what can be done there. */
const SCHEDULE_EDIT_COPY: Readonly<Record<string, WorkflowProblemShape['messageKey']>> = {
    currentness_conflict: 'workflows.triggers.hosted.changedElsewhere',
    data_view_rearm_required: 'workflows.triggers.hosted.cannotChange',
    data_view_needs_new_view: 'workflows.triggers.hosted.viewGone',
    source_unavailable: 'workflows.triggers.hosted.viewGone',
};

export function resolveWorkflowRepositoryCheckoutProblem(refusal: ManagedWorkspaceTargetRequired) {
    return { ...present(null, {
        messageKey: 'workflows.destination.repository.machineCheckoutRequired',
        repair: 'none', accessibilitySemantics: 'alert',
    }), code: refusal.kind };
}

/** Why a waiting date stayed where it is, and what the person can do instead. A withdrawn ask says nothing. */
export function resolveWaitingOccurrenceProblem(error: unknown): string | null {
    if (!isActionExecuteFailure(error)) return resolveWorkflowProblemPresentation(error, 'run').message;
    if (isActionApprovalDeclinedErrorCode(error.errorCode)) return null;
    switch (error.errorCode) {
        case 'target_unavailable': {
            const { details } = error;
            const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : undefined;
            if (reason === WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1) return t('workflows.waiting.refused.project');
            // The Home may not start this date in the cloud; anything else about the preset has its own words already.
            if (reason === 'permission_denied') return t('workflows.waiting.refused.cloud');
            return (typeof reason === 'string' ? describeManagedAcquisitionRefusal(reason, details) : null) ?? t('workflows.waiting.refused.machine');
        }
        case 'machine_reach_denied': return t('workflows.waiting.refused.machine');
        case 'requester_custody_unavailable': return t('workflows.waiting.refused.signIn');
        case 'automation_rearm_required': return t('workflows.waiting.refused.fixedMachine');
        case 'ineligible_state': return t('workflows.waiting.refused.started');
        case 'currentness_conflict': return t('workflows.waiting.refused.changed');
        case 'automation_run_not_found':
        case 'run_not_found': return t('workflows.waiting.refused.gone');
        default: return presentActionExecutionFailure(error).reason;
    }
}

/** Why a skipped date stayed skipped. `current` is its state after the refusal, null when it can't be read. */
export function resolveSkipUndoProblem(error: unknown, current: WorkflowRunSummaryV1['state'] | null): string | null {
    if (!isActionExecuteFailure(error)) return resolveWaitingOccurrenceProblem(error);
    switch (error.errorCode) {
        case 'currentness_conflict': return current === null || current === 'queued' || current === 'cancelled'
            ? t('workflows.waiting.undoRefused.changed') : t('workflows.waiting.undoRefused.taken');
        // Nothing took it, yet its schedule no longer names a computer that could.
        case 'ineligible_state': return current === null || current === 'cancelled'
            ? t('workflows.waiting.undoRefused.setUpAgain') : t('workflows.waiting.undoRefused.taken');
        // A stopped one-time Run has no computer left to choose, so keep its date skipped and say why.
        case 'target_unavailable': return current === null || current === 'cancelled'
            ? t('workflows.run.machineEnded', { machine: undefined }) : resolveWaitingOccurrenceProblem(error);
        case 'automation_rearm_required': return t('workflows.waiting.undoRefused.setUpAgain');
        case 'automation_later_occurrence_taken': return t('workflows.waiting.undoRefused.laterTaken');
        default: return resolveWaitingOccurrenceProblem(error);
    }
}

type WorkflowProblemScope = 'run' | 'start' | 'schedule' | 'failedTests' | 'definition' | 'savedTrigger';

/** Localize Workflow repairs and preserve shared Action refusals with their diagnostics. */
export function resolveWorkflowProblemPresentation(
    error: unknown,
    scope?: WorkflowProblemScope,
    target?: Readonly<{
        machineName?: string | null;
        readPresetName?: (profileId: string) => string | null;
    }>,
): WorkflowProblemPresentation {
    if (error instanceof WorkflowActionError && error.rawCode === 'approval_rejected') {
        const details = error.rawDetails;
        const declinedByAccountId = details && typeof details === 'object'
            && 'decidingAccountId' in details && typeof details.decidingAccountId === 'string'
            ? details.decidingAccountId : undefined;
        return {
            ...present(null, { ...GENERIC_SHAPE, repair: 'none', accessibilitySemantics: 'status' }),
            message: formatApprovalDecisionFailureLabel(error.rawCode) ?? t('approvals.status.rejected'),
            declinedByAccountId,
        };
    }
    const problem = resolveWorkflowProblemCopy(error, scope, target?.readPresetName);
    const actionFailure = error instanceof WorkflowActionError ? error.actionFailure : undefined;
    const refusedAtAuthorization = actionFailure?.failureCause?.phase === 'execution_authorization';
    const causeCode = actionFailure?.failureCause?.errorCode;
    const connectionUnavailable = problem.code === 'storage_unavailable'
        && (isHomeUnreachableFailureCode(causeCode) || isMachineUnreachableFailureCode(causeCode));
    const machineUnavailable = problem.code === 'target_unavailable' && readMachineAvailabilityReason(actionFailure?.details) !== undefined;
    if (actionFailure && (machineUnavailable || connectionUnavailable
        || (problem.code === null && (refusedAtAuthorization || problem.repair === 'retry')))) {
        const presented = presentActionExecutionFailure(actionFailure, problem.message, {
            closedCodesOnly: true,
            targetUnavailableMessage: problem.message,
            ...(machineUnavailable && target?.machineName ? { machine: { displayName: target.machineName } } : {}),
        });
        const refused = isActionTurnedOffErrorCode(actionFailure.errorCode)
            || describeActionExecutionPrerequisite(actionFailure.errorCode) !== null
            || refusedAtAuthorization;
        return {
            ...problem,
            message: presented.reason,
            technicalDetails: presented.technicalDetails,
            ...(refused ? { repair: 'none', repairLabel: null } as const : {}),
            ...(refusedAtAuthorization && actionFailure.errorCode === PQ_ACCOUNT_FOREIGN_MACHINE
                ? { startRecovery: 'choose_own_machine' } as const : {}),
        };
    }
    const authorization = error instanceof WorkflowActionError
        ? ExternalActionHttpErrorSchema.safeParse(error.rawDetails) : null;
    const authorizationPhase = authorization?.success && 'authorizationRefusal' in authorization.data
        ? authorization.data.authorizationRefusal : undefined;
    const technicalCode = problem.code ?? (authorizationPhase && authorization?.success
        ? 'code' in authorization.data ? authorization.data.code : authorization.data.error
        : error instanceof WorkflowActionError ? error.rawCode : null);
    if (technicalCode === null) return problem;
    const failure = error instanceof WorkflowActionError ? error.failure : null;
    const details = failure && 'details' in failure ? failure.details : null;
    const scheduleSharing = failure?.errorCode === 'invalid_input' && failure.details?.code === 'workflow_schedule_sharing_conflict'
        ? failure.details.scheduleSharing : undefined;
    const roleLeftOut = readRoleLeftOutV1(details);
    const rawDetails = error instanceof WorkflowActionError ? error.rawDetails : null;
    const actionDetails = actionFailure?.details;
    // Start preflight identifies the block so the App can name it in the current language.
    const refusedStep = scope === 'start' && actionFailure?.errorCode === 'requester_account_material_unavailable'
        && actionFailure.effectAttempted === false && actionDetails
        && typeof actionDetails === 'object' && 'blockId' in actionDetails && typeof actionDetails.blockId === 'string'
        && 'actionId' in actionDetails && typeof actionDetails.actionId === 'string'
        ? t('workflows.start.accountOnlyStep', {
            step: 'blockTitle' in actionDetails && typeof actionDetails.blockTitle === 'string'
                ? actionDetails.blockTitle : actionDetails.blockId,
        }) : null;
    return { ...problem,
        ...(refusedStep ? { message: refusedStep, startRecovery: 'choose_own_machine' } as const : {}),
        ...(scope === 'start' && problem.code === 'role_policy_unenforceable' && rawDetails
            && typeof rawDetails === 'object' && 'field' in rawDetails && typeof rawDetails.field === 'string'
            ? { inputField: rawDetails.field } : {}),
        ...(roleLeftOut ? { message: t(`workflows.problem.roleLeftOut.${roleLeftOut.reason}`, { role: roleLeftOut.name }) } : {}),
        ...(scheduleSharing === undefined ? {} : { message: t(`workflows.triggers.editor.scheduleSharing.${scheduleSharing}`) }),
        ...(authorizationPhase ? { message: t('session.startFailure.cause.permission_denied'),
            repair: 'none', repairLabel: null } as const : {}),
        ...(problem.code === 'target_unavailable' && target?.machineName
            ? { message: `${target.machineName}: ${problem.message}` } : {}),
        technicalDetails: [
        { key: 'code', label: t('workflows.run.technical.failureCode'), value: technicalCode },
        ...(error instanceof WorkflowActionError && error.requestId ? [{ key: 'requestId',
            label: t('approvals.failureTechnicalLabels.requestId'), value: error.requestId }] : []),
        ...(authorizationPhase ? [{ key: 'authorization-phase',
            label: t('approvals.failureTechnicalLabels.causePhase'), value: authorizationPhase }] : []),
        ...(details && 'reason' in details && typeof details.reason === 'string'
            ? [{ key: 'reason', label: t('workflows.run.technical.failureCause'), value: details.reason }] : []),
    ] };
}

export function hostedWorkflowNeedsNewBrokerConsent(code: string | null | undefined): boolean {
    return code === 'broker_credential_replaced' || code === 'broker_credential_withdrawn';
}

export function isHostedWorkflowLoginIneligible(code: string | null): boolean {
    return code === 'hosted_worker_use_not_allowed' || code === 'secret_requires_home_managed_storage'
        || code === 'external_secret_unsupported';
}

export function describeUnavailableWorkflowArtifactReference(kind: 'skill' | 'preset', displayName?: string | null): string {
    const label = t(`artifacts.teamReferences.kinds.${kind}`);
    const reference = displayName ? `${label} (${displayName})` : label;
    return `${reference} · ${t('artifacts.notFoundReason')}`;
}

function resolveWorkflowProblemCopy(
    error: unknown,
    /**
     * `run`: a control on a Run (Stop, Pause, a hold's answer). A Run has no local work to keep, so a
     * revision conflict there says the Run moved on rather than the editor's reassurance.
     * `start`: a Run its computer should have started later, for which the Workflow changed meanwhile.
     * `schedule`: a saved Data View schedule's own editor.
     * `definition`: the read of a saved Workflow, whose refusal names the Workflow and not a Run of it.
     * `savedTrigger`: the trigger list's alert includes the existing advice when a press gets no usable answer.
     */
    scope?: WorkflowProblemScope,
    readPresetName?: (profileId: string) => string | null,
): WorkflowProblemPresentation {
    if (isDemoUnavailable(error)) return {
        code: DEMO_UNAVAILABLE, title: t('common.demo.notInDemo'), message: t('common.demo.notInDemoReason'),
        repair: 'none', repairLabel: null, accessibilitySemantics: 'status',
    };
    const code = error instanceof WorkflowActionError && isWorkflowOperationErrorCode(error.code) ? error.code : null;
    if (scope === 'definition' && code === 'history_not_readable') return {
        ...describeWorkflowOperationProblem(code), message: formatWorkflowDefinitionContentUnavailableReason(code),
    };
    const accountPool = describeConnectedAccountPoolRefusal(error instanceof WorkflowActionError ? error.actionFailure : error);
    if (accountPool) return { ...present(code, { ...GENERIC_SHAPE, repair: 'none' }), message: accountPool };
    const scheduleCopy = scope === 'schedule' && error instanceof WorkflowActionError ? SCHEDULE_EDIT_COPY[error.rawCode ?? ''] : undefined;
    if (scheduleCopy) return present(code, { ...GENERIC_SHAPE, messageKey: scheduleCopy, repair: 'none' });
    if (
        isAutomationApiErrorCode(error, 'automation_resource_consent_required')
        || (code === null && error instanceof WorkflowActionError && error.rawCode === 'automation_resource_consent_required')
    ) {
        return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.problem.automationResourceConsentRequired', repair: 'none',
        });
    }
    if (error instanceof WorkflowActionError && error.code === WORKFLOW_TRIGGER_PROJECT_REQUIRED) return present(null, {
        ...GENERIC_SHAPE, messageKey: 'projects.noneOpenDescription', repair: 'none',
    });
    if (error instanceof WorkflowActionError) {
        const brokerCode = code === 'storage_unavailable' ? error.failureCause?.errorCode : code ?? error.rawCode;
        if (brokerCode === 'gitlab_webhook_signing_unavailable') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'projects.deployments.overviewStatus.pushAccount.askOnly', repair: 'none',
        });
        const details = error.rawDetails;
        if (brokerCode === 'broker_signer_unavailable') return present(null, {
            ...GENERIC_SHAPE, messageKey: details && typeof details === 'object' && 'databaseLogin' in details
                ? 'workflows.bi.hostedBrokerSignerOrLoginUnavailable' : 'workflows.bi.hostedBrokerSignerUnavailable', repair: 'none',
        });
        if (brokerCode === 'broker_permission_unconfirmed') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'standingPermissions.pausedProblem', repair: 'none',
        });
        if (brokerCode === 'broker_enrollment_invalid' || brokerCode === 'broker_scope_mismatch') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.bi.hostedBrokerPackageInvalid', repair: 'none',
        });
    }
    if (code === null && error instanceof WorkflowActionError) {
        const details = error.rawDetails;
        if (error.rawCode === 'profile_launch_unavailable'
            && details && typeof details === 'object' && 'reason' in details
            && (details.reason === 'forbidden' || details.reason === 'profile-not-found'
                || details.reason === 'profile_artifact_access_unavailable')) {
            const name = 'profileId' in details && typeof details.profileId === 'string'
                ? readPresetName?.(details.profileId) : undefined;
            return { ...present(null, { ...GENERIC_SHAPE, repair: 'none' }),
                message: describeUnavailableWorkflowArtifactReference('preset', name) };
        }
        if (error.rawCode === 'listing_unavailable' || (error.rawCode === 'not_found'
            && details && typeof details === 'object' && 'registryStatus' in details)) {
            return present(null, { ...GENERIC_SHAPE, messageKey: 'capabilities.store.listing.removedBody', repair: 'none' });
        }
        const authorizationCopy = readWorkflowAuthorizationProblemCopy(error.rawCode);
        if (authorizationCopy) {
            return present(null, { ...workflowProblemShape('access_denied'), messageKey: authorizationCopy.key });
        }
        const shareRefusal = resolveMachineShareRefusalCopy(error.rawCode, null);
        if (shareRefusal) return { ...present(null, { ...GENERIC_SHAPE, repair: 'none' }), message: shareRefusal.message };
        // A computer that keeps no usable sign-in of this person can't start their repository file on a schedule.
        if (error.rawCode === WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1) return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.destination.repository.scheduleRestricted', repair: 'none',
        });
        if (error.rawCode === 'mcp_sign_in_required') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.problem.mcpWebhookSignInRequired', repair: 'none',
        });
        if (error.rawCode === 'hosted_data_view_schedule_start_past') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.bi.hostedScheduleStartPast', repair: 'none',
        });
        if (error.rawCode === 'data_view_access_denied') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.problem.accessDenied', repair: 'none',
        });
        if (error.rawCode === 'data_view_create_again') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.bi.hostedResultCreateAgain', repair: 'none',
        });
        if (error.rawCode === 'data_view_needs_new_view') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.bi.hostedResultNeedsNewView', repair: 'none',
        });
        if (error.rawCode === 'data_view_rearm_required') return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.bi.hostedResultNeedsRearm', repair: 'none',
        });
        if (isHostedWorkflowLoginIneligible(error.rawCode)) return present(null, {
            ...GENERIC_SHAPE, messageKey: 'workflows.triggers.hosted.cloudReadableLogin', repair: 'none',
        });
        const discussionCode = DiscussionErrorCodeV1Schema.safeParse(error.rawCode);
        const originatedInDiscussion = details && typeof details === 'object' && 'origin' in details && details.origin === 'discussion';
        if (discussionCode.success || (originatedInDiscussion && error.rawCode === 'outcome_unknown')) {
            const code = discussionCode.success ? discussionCode.data : 'outcome_unknown';
            const label = discussionFailureLabel(code);
            const participant = details && typeof details === 'object' && 'participantLabel' in details
                && typeof details.participantLabel === 'string' ? details.participantLabel : null;
            return {
                ...present(null, { ...GENERIC_SHAPE, repair: 'none' }),
                message: participant === null ? label
                    : code === 'discussion_access_forbidden'
                        ? t('session.collaboration.discussion.invite.sessionRefused', { name: participant })
                        : `${participant} · ${label}`,
            };
        }
    }
    if (code === null && error instanceof WorkflowActionError && error.rawCode === 'preset_limit_reached') {
        const { run, serverId } = (error.rawDetails ?? {}) as WorkflowPresetBusyDetails;
        if (serverId) return { ...present(null, { ...GENERIC_SHAPE, repair: 'none' }),
            message: run ? t('workflows.destination.now.presetBusy', { run: run.title }) : t('workflows.destination.now.presetFull'),
            ...(run?.exists ? { machineLink: { label: t('workflows.destination.now.open'), target: { serverId, runId: run.id } } } : {}) };
    }
    const computer = error instanceof WorkflowActionError
        ? (error.rawDetails as WorkflowComputerRefusalDetails | undefined)?.machine : undefined;
    const machineLink = computer ? { label: t('runs.openMachine'), target: computer } : undefined;
    if (code === null && error instanceof WorkflowActionError && error.rawCode === 'full_access_required'
        && (error.rawDetails as WorkflowComputerRefusalDetails | undefined)?.startsWithoutAccountKey)
        return { ...present(null, { ...GENERIC_SHAPE, repair: 'none' }), message: t('managedMachines.creation.fullAccessAfterCreation'),
            startRecovery: 'choose_own_machine', ...(machineLink ? { machineLink } : {}) };
    if (code === null && error instanceof WorkflowActionError && error.rawCode === 'creation_canceled')
        return { ...present(null, { ...GENERIC_SHAPE, repair: 'none', accessibilitySemantics: 'status' }), message: t('workflows.runState.cancelled') };
    const workflowError = error instanceof WorkflowActionError ? error : null;
    const failure = workflowError?.failure;
    if (failure?.errorCode === 'resume_failed') {
        return { ...present(code, { ...GENERIC_RUN_FAILURE, repair: 'none' }),
            message: presentSessionActivationFailure(failure.details).message };
    }
    if (failure?.errorCode === 'ineligible_state' && failure.details?.reason === WORKFLOW_WORK_CAPACITY_RAISE_REFUSED_V1) {
        return present(code, { ...workflowProblemShape('ineligible_state'), repair: 'none',
            messageKey: 'sessionWork.workflowCapacity.raiseRefused' });
    }
    const ownerChange = describeWorkflowEnvironmentOwnerChange(workflowError?.rawCode ?? code, failure?.error ?? workflowError?.actionFailure?.error);
    if (ownerChange) return { ...present(code, GENERIC_RUN_FAILURE), message: ownerChange };
    if (failure?.errorCode === 'currentness_conflict' || failure?.errorCode === 'invalid_input' || failure?.errorCode === 'run_access_denied') {
        const copy = readWorkflowOperationProblemCopyV1(failure.errorCode, failure.details);
        if (copy.key !== WORKFLOW_OPERATION_PROBLEM_COPY_V1[failure.errorCode].key) {
            return present(code, { ...workflowProblemShape(failure.errorCode), messageKey: copy.key, repair: 'none' });
        }
    }
    if (failure?.errorCode === 'invalid_input') {
        const conversationAgent = failure.details?.issues?.find(isWorkflowConversationAgentIssueV1);
        if (conversationAgent) {
            return { ...present(code, { ...workflowProblemShape('invalid_input'), repair: 'none' }),
                message: t('workflows.issue.conversationAgentDiffers', { step: failure.details?.blockTitle ?? failure.details?.blockId ?? '' }) };
        }
        for (const issue of failure.details?.issues ?? []) {
            if (issue.code !== 'invalid_input' && issue.code !== 'missing_reference') continue;
            const name = typeof issue.path === 'string' ? /^\/inputs\/([^/]+)$/.exec(issue.path)?.[1] : undefined;
            if (name === undefined) continue;
            const field = formatWorkflowFieldLabel(name.replace(/~1/g, '/').replace(/~0/g, '~'));
            return { ...present(code, { ...workflowProblemShape('invalid_input'), repair: 'none' }),
                message: t(issue.code === 'missing_reference' ? 'workflows.issue.fieldMissing' : 'workflows.issue.fieldInvalid', { field }) };
        }
        const pointers = (failure.details?.issues ?? []).flatMap(issue => typeof issue.path === 'string' ? [issue.path] : []);
        const message = formatWorkflowActionInputIssueFields(listWorkflowActionInputIssueFieldsV1(pointers, 'workflow'));
        if (message) return { ...present(code, workflowProblemShape('invalid_input')), message };
    }
    const exactTurn = formatExactTurnAutomationError(error);
    if (exactTurn) return { ...present(code, workflowProblemShape('ineligible_state')), message: exactTurn.message };
    // The start reads the suite as it is now, so a refresh changes nothing: its failed tests only fit the version they ran in.
    if (scope === 'failedTests' && code === 'currentness_conflict') {
        return present(code, { ...workflowProblemShape('currentness_conflict'), messageKey: 'workflows.problem.suiteChangedSinceRun', repair: 'none' });
    }
    if (scope && code === 'currentness_conflict') {
        return present(code, { ...workflowProblemShape('currentness_conflict'),
            messageKey: scope === 'run' ? 'workflows.problem.runMovedOn' : 'workflows.problem.changedAfterStart' });
    }
    // Only a control on a Run waits for earlier work to stop; a save or a start just got no answer.
    if (scope !== 'run' && code === 'workflow_outcome_unresolved') {
        if (scope === 'savedTrigger') return {
            ...present(code, workflowProblemShape(code)),
            message: `${t('projects.scripts.run.unknown')} ${t('common.refresh')}`,
        };
        return present(code, { ...workflowProblemShape(code), messageKey: 'workflows.problem.unanswered' });
    }
    // Without a named agent the list itself could not be read, which has its own sentence.
    const ownAgentId = workflowError?.rawCode === 'ACP_CATALOG_UNAVAILABLE'
        ? (workflowError.rawDetails as { definitionId?: unknown } | undefined)?.definitionId : undefined;
    if (typeof ownAgentId === 'string') {
        return { ...present(code, { ...GENERIC_SHAPE, repair: 'none' }), message: t('workflows.recovery.ownAgentUnavailable', { agent: readAcpDefinitionDisplayIdV1(ownAgentId) }) };
    }
    if (failure?.errorCode === 'source_unavailable' && failure.details && 'blockTitle' in failure.details) {
        const problem = describeWorkflowOperationProblem(failure.errorCode);
        return { ...problem, message: `${failure.details.blockTitle} · ${problem.message}` };
    }
    if (failure?.errorCode === 'workflow_conversation_unavailable' && failure.details) {
        return { ...present(code, workflowProblemShape('workflow_conversation_unavailable')),
            message: formatWorkflowReasonDetails(failure.details) };
    }
    if (failure?.errorCode === 'target_unavailable' && failure.details && 'reason' in failure.details
        && failure.details.reason !== undefined) {
        if (failure.details.reason === 'workspace_unavailable') {
            const workspaceProblem = describeWorkflowWorkspaceProblem(failure.details.errorCode, code);
            if (workspaceProblem) return workspaceProblem;
            if (failure.details.errorCode === 'agent_isolation_unavailable') return present(code, {
                ...workflowProblemShape('target_unavailable'), messageKey: 'errors.agentIsolationUnavailable', repair: 'none',
            });
        }
        return describeWorkflowTargetUnavailableProblem({ ...failure.details, reason: failure.details.reason });
    }
    if (failure?.errorCode === 'recipient_key_unavailable' && failure.details?.reason === 'plain_account') {
        return present(code, { ...workflowProblemShape('recipient_key_unavailable'), messageKey: 'workflows.problem.encryptedWorkflowPlainAccount' });
    }
    if (failure?.errorCode === 'content_unavailable' && failure.details !== undefined) {
        if (failure.details.reason === WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1) {
            return present(code, { ...workflowProblemShape('content_unavailable'), repair: 'none',
                messageKey: readWorkflowOperationProblemCopyV1(failure.errorCode, failure.details).key });
        }
        if (failure.details.reason === 'not_found') {
            return { ...present(code, { ...workflowProblemShape('content_unavailable'),
                messageKey: WORKFLOW_CONTENT_REASON_KEYS.not_found }), missingDefinition: true };
        }
        if (failure.details.reason === 'account_role_overrides_unavailable') {
            return present(code, { ...workflowProblemShape('content_unavailable'),
                titleKey: 'workflows.problem.accountRolesUnavailableTitle',
                messageKey: 'workflows.problem.accountRolesUnavailable', repair: 'retry' });
        }
        if (failure.details.reason === 'ended_before_start') {
            // Nothing is private here: the Run ended before it stored anything, and it says how.
            const { state, errorCode } = failure.details;
            const ended = present(code, { ...workflowProblemShape('content_unavailable'),
                titleKey: `workflows.runState.${state}`, messageKey: 'approvals.confidential.inputsNothingRan' });
            const cause = resolveWorkflowRunProblemPresentation({ state, errorCode });
            return cause ? { ...ended, message: cause.message } : ended;
        }
        return present(code, { ...workflowProblemShape('content_unavailable'),
            messageKey: WORKFLOW_CONTENT_REASON_KEYS[failure.details.reason] });
    }
    if (code === 'target_unavailable' && error instanceof WorkflowActionError) {
        const pool = MachinePoolResolveResultV1Schema.safeParse(error.rawDetails).data;
        if (pool?.kind === 'unavailable' && pool.reason !== 'managed_preset_unavailable') {
            return { ...describeWorkflowOperationProblem(code), message: describeMachinePoolUnavailable({ reason: pool.reason, code: pool.code }) };
        }
    }
    if (error instanceof WorkflowActionError && error.rawCode === 'access_denied'
        && error.failureCause?.phase === 'machine.access') {
        return present(code, { ...workflowProblemShape('access_denied'), messageKey: 'session.machineNoLongerAvailable' });
    }
    if (error instanceof WorkflowActionError && error.failureCause?.errorCode === PAIRING_CONTENT_RELINK_REQUIRED) {
        const reason = resolveRequesterAccountMaterialCauseCopy(PAIRING_CONTENT_RELINK_REQUIRED, error.failureCause);
        if (reason) return { ...present(code, { ...GENERIC_SHAPE, repair: 'none' }), message: reason };
    }
    if ((code === 'access_denied' || code === 'admission_unavailable') && error instanceof WorkflowActionError) {
        const reason = resolveRequesterAccountMaterialCauseCopy(code, error.failureCause);
        if (reason) return { ...describeWorkflowOperationProblem(code), message: reason };
    }
    if (code !== null) return describeWorkflowOperationProblem(code);
    if (error instanceof WorkflowActionError && error.rawCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) return present(null, UNAVAILABLE_TARGET);
    // A cloud computer that couldn't be made for the Run keeps its own reason.
    const creation = error instanceof WorkflowActionError && error.rawCode !== null
        ? describeMachinePoolRefusal(error.rawCode)
            ?? describeManagedAcquisitionRefusal(error.rawCode, error.rawDetails)
            ?? presentSessionStartupFailureCause(error.rawCode) ?? describeComputerNotReady(error.rawCode) : undefined;
    const fallback = scope === 'savedTrigger' ? `${t('automations.detail.runFailed')} ${t('errors.tryAgain')}` : undefined;
    const message = creation ?? fallback;
    return { ...present(null, GENERIC_SHAPE), ...(message ? { message } : {}), ...(machineLink ? { machineLink } : {}) };
}

/** Why the computer that a Run waited for could not be made ready, before the Run exists and on the Run itself. */
function describeComputerNotReady(code: string): string | undefined {
    return describeManagedCreationFailureCode({ code })
        ?? (code.startsWith('machine_setup_') ? t('workflows.problem.machineSetupFailed') : undefined);
}

/** The Pool's own answer, never the limit of a preset in it. */
function describeMachinePoolRefusal(code: string): string | undefined {
    return code === 'pool_not_found' ? t('machinePools.poolNotFound')
        : code === 'maximum_reached' ? describeMachinePoolUnavailable({ reason: code }) : undefined;
}

/** A known private-read reason from the metadata owner uses the same presentation as an Action failure. */
export function describeWorkflowOperationProblem(code: WorkflowOperationErrorCodeV1): WorkflowProblemPresentation {
    const problem = present(code, workflowProblemShape(code));
    if (code !== 'requester_account_material_unavailable') return problem;
    const message = resolveActionExecutionFailureMessage({ ok: false, errorCode: code, error: code }, problem.message);
    return { ...problem, message: message ?? problem.message };
}

export function describeWorkflowTargetUnavailableProblem(diagnostic?: Readonly<{
    reason: WorkflowTargetUnavailableReasonV1;
    errorCode?: string;
    platformReason?: 'os' | 'arch';
    agentId?: string;
    settingSource?: WorkflowTargetUnavailableDetailsV1['settingSource'];
    settingId?: WorkflowTargetUnavailableDetailsV1['settingId'];
    roleId?: string;
}> & RoleEngineUnavailableDisplayV1): WorkflowProblemPresentation {
    const reason = diagnostic?.reason;
    const copy = readWorkflowOperationProblemCopyV1('target_unavailable', diagnostic);
    const presentation = present('target_unavailable', { ...UNAVAILABLE_TARGET, messageKey: copy.key,
        ...(reason === undefined ? {} : WORKFLOW_TARGET_REASON_SHAPES[reason]),
        ...(reason === 'platform_unsupported' && diagnostic?.platformReason === 'arch'
            ? { messageKey: 'machineAgents.unsupportedArch' } : {}) });
    if (reason === 'selection_unavailable' && diagnostic?.settingSource) {
        const message = isOwnLeveledSettingSource(diagnostic.settingSource) ? t('workflows.problem.preExecution.ownSettingUnreadable')
            : t('workflows.problem.preExecution.settingUnreadable', { place: describeLeveledSettingPlace(diagnostic.settingSource, {}) });
        const setting = leveledSettingTitle(diagnostic.settingId);
        return { ...presentation, message: setting ? `${setting} · ${message}` : message };
    }
    if (reason === 'agent_not_installed' && diagnostic?.agentId) return { ...presentation, missingAgentId: diagnostic.agentId };
    if (reason !== 'engine_unavailable' || !diagnostic?.roleName) return presentation;
    const roleName = roleDisplayName({ roleId: diagnostic.roleId ?? '', name: diagnostic.roleName });
    const installed = diagnostic.installedAgents;
    const inventory = installed === undefined ? t('workflows.problem.preExecution.machineCheckFailed')
        : `${t('machineDetailPage.toolsTab.installed')} · ${installed.join(', ') || t('common.none')}`;
    return { ...presentation, message: `${roleName} · ${t('workflows.issue.chooseWorkflowAgent')}\n${inventory}` };
}

/** Names a missing Agent and the computer it is missing on; a person who manages that computer can set it up there. */
export function nameMissingAgentProblem<T extends WorkflowProblemPresentation | null>(problem: T,
    machine: Readonly<{ name: string | null; canManage: boolean }>): T {
    if (!problem?.missingAgentId) return problem;
    const agent = resolveAgentCatalogTitle(problem.missingAgentId);
    const repair = machine.canManage ? 'agent_setup' : 'none';
    return { ...problem, repair, repairLabel: repairLabelFor(repair),
        message: machine.name ? t('machineAgents.blockNotInstalled', { agent, machine: machine.name })
            : `${agent} · ${t('machineAgents.notInstalled')}` };
}

const WORKFLOW_WORKSPACE_PROBLEM_KEYS = {
    workspace_unavailable: 'workflows.problem.workspaceUnavailable',
    workspace_conflict: 'workflows.problem.workspaceConflict',
    workspace_target_unavailable: 'workflows.problem.preExecution.sessionWorkspaceRequired',
    committed_revision_unavailable: 'workflows.problem.committedRevisionUnavailable',
    REMOTE_AUTH_REQUIRED: 'workflows.problem.repositoryAccountUnavailable',
} as const;

/** Why a folder or commit can't be used, for a refused Start, a failed Run and its failed step. */
export function describeWorkflowWorkspaceProblem(
    reason: string | undefined, code: WorkflowOperationErrorCodeV1 | null = 'target_unavailable',
): WorkflowProblemPresentation | null {
    if (reason === undefined) return null;
    const messageKey = readWorkflowProjectFilesCopyProblemCopyV1(reason)?.key
        ?? (Object.hasOwn(WORKFLOW_WORKSPACE_PROBLEM_KEYS, reason)
            ? WORKFLOW_WORKSPACE_PROBLEM_KEYS[reason as keyof typeof WORKFLOW_WORKSPACE_PROBLEM_KEYS] : undefined);
    if (!messageKey) return null;
    return present(code, { ...workflowProblemShape('target_unavailable'), repair: 'none', messageKey });
}

const GENERIC_RUN_FAILURE: WorkflowProblemShape = {
    messageKey: 'errors.operationFailed', repair: 'none', accessibilitySemantics: 'alert',
};

export function describeWorkflowSavedContentAuthorshipProblem(
    code: string, cause?: ActionFailureCauseV1, scope: 'run' | 'step' = 'run',
): WorkflowProblemPresentation | null {
    if (code !== SAVED_CONTENT_AUTHORSHIP_REQUIRED) return null;
    const details = cause?.errorCode === code && 'details' in cause ? cause.details : undefined;
    const message = describeSavedContentAuthorshipRefusal(code, details);
    if (message !== null) return { ...present(null, GENERIC_RUN_FAILURE), message };
    return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: scope === 'step' ? 'common.requestFailed' : 'errors.workflowAuthorshipRequired',
    });
}

/** A Run can fail before it has an invocation that could carry its cause. */
export function resolveWorkflowRunProblemPresentation(
    run: Pick<WorkflowRunSummaryV1, 'state' | 'errorCode'>,
    cause?: ActionFailureCauseV1,
    machineLabel?: string | null,
): WorkflowProblemPresentation | null {
    const code = run.errorCode ?? null;
    if (run.state === 'missed') return present(null, {
        messageKey: code === 'machine_offline' ? 'workflows.triggers.once.missedOffline'
            : code === 'machine_presence_at_due_unavailable' ? 'workflows.triggers.once.missedUnavailable'
                : 'workflows.triggers.once.missed',
        repair: 'none', accessibilitySemantics: 'status',
    });
    if ((run.state === 'cancelled' || run.state === 'outcome_uncertain' || run.state === 'failed') && code === WORKFLOW_RUN_MACHINE_ENDED_V1) {
        return {
            ...present(code, { ...GENERIC_RUN_FAILURE, repair: 'none' }),
            message: t('workflows.run.machineEnded', { machine: machineLabel ?? undefined }),
        };
    }
    if (code === null || (run.state !== 'failed' && run.state !== 'interrupted' && run.state !== 'dispatch_failed')) return null;
    if (cause?.errorCode === code) {
        if (code === WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 && cause.phase === WORKFLOW_TRIGGER_PREVIEW_SOURCE_PHASE_V1) {
            return present(null, { ...GENERIC_RUN_FAILURE, messageKey: 'errors.workflowPreviewSaveRequired' });
        }
        if (code === 'target_unavailable') {
            return describeWorkflowTargetUnavailableProblem('diagnostic' in cause ? cause.diagnostic : undefined);
        }
    }
    const questionRefusal = describeQuestionAnswerRefusal(cause?.errorCode);
    if (questionRefusal !== null) return { ...present(null, GENERIC_RUN_FAILURE), message: questionRefusal };
    return describeWorkflowSavedContentAuthorshipProblem(code, cause)
        ?? describeKnownWorkflowRunFailure(code, undefined, machineLabel) ?? present(null, GENERIC_RUN_FAILURE);
}

/** Why the account, Provider connection or key a step uses stopped it, by its name; for a missing Allow, also where the person gives it. */
export function describeWorkflowStepSignInRefusal(code: string, recordedMessage: string | undefined): string | null {
    if (code === 'connected_account_own_machine_required') return presentSessionStartupFailureCause(code);
    const name = readWorkflowStepRefusedNameV1(recordedMessage);
    if (name === null) return null;
    const poolWithoutAccount = presentPoolWithoutAccount(code, name);
    if (poolWithoutAccount) return poolWithoutAccount;
    if (code === 'hosted_worker_use_not_allowed') return t('workflows.problem.scheduledSignInNotAllowed', { name });
    const cause = code === 'placement_cannot_use_provider' ? describeWorkflowOperationProblem(code).message : presentSessionStartupFailureCause(code);
    return cause ? `${name}: ${cause}` : recordedMessage ?? null;
}

/** The Run's sign-in or access ended: the sentence recorded with the refusal says which, the code only that something was denied. */
export function describeWorkflowAccessRefusal(code: string, recordedMessage: string | undefined): string | null {
    if (code !== 'run_access_denied' || recordedMessage === undefined || !/\s/.test(recordedMessage)) return null;
    const signInEnded = readWorkflowOperationProblemCopyV1(code, { reason: 'credential_not_current' });
    return recordedMessage === signInEnded.text ? t('workflows.problem.credentialNotCurrent') : recordedMessage;
}

export function describeWorkflowEnvironmentOwnerChange(code: string | null, message?: string): string | null {
    return code === 'source_unavailable' && message === AUTOMATIC_DEPLOYMENT_ENVIRONMENT_OWNER_CHANGED_MESSAGE_V1
        ? t('workflows.problem.deploymentEnvironmentOwnerChanged') : null;
}

export function describeWorkflowResultContractFailure(code: string | undefined): string | null {
    if (code === 'schema_mismatch') return t('workflows.recovery.stepResultWrongForm');
    return code === 'invalid_result_contract' ? t('workflows.recovery.stepAnswerWrongFormat') : null;
}

/** Why a Run started from a chosen step can't reuse what came before it, and what helps. */
const REPLAY_REFUSAL_COPY: Readonly<Partial<Record<string, TranslationKeyNoParams>>> = {
    workflow_seed_input_changed: 'workflows.problem.replayValueChanged',
    workflow_seed_custody_unavailable: 'workflows.problem.replayStepNotContinuable',
};

const WORKFLOW_REMOTE_SESSION_START_REFUSAL_COPY = {
    [WORKFLOW_ENCRYPTED_REMOTE_SESSION_REQUIRES_OWN_LEAD_V1]: {
        key: 'workflows.problem.encryptedRemoteSessionRequiresOwnLead',
    },
    [WORKFLOW_API_TOKEN_REMOTE_SESSION_REQUIRES_LEAD_V1]: {
        key: 'workflows.problem.apiTokenRemoteSessionRequiresLead',
    },
} as const;

/** A measuring step that gave no number stops with the code of its reading. */
const UNREADABLE_REPORT_CODES: ReadonlySet<string> = new Set<Extract<WorkflowReadingV1, { kind: 'unavailable' }>['reason']>([
    'missing_report', 'malformed_report', 'truncated_report', 'report_unreadable', 'revision_unavailable']);

/** Worker replies can carry either a known Run cause or ordinary result text. */
export function describeKnownWorkflowRunFailure(
    code: string, recordedMessage?: string, machineLabel?: string | null, result?: unknown,
): WorkflowProblemPresentation | null {
    const taskRefusal = describeTaskActionRefusal(code, result);
    if (taskRefusal !== null) return { ...present(null, GENERIC_RUN_FAILURE), message: taskRefusal };
    if (code === WORKFLOW_TEST_EVENT_VALUE_MISSING) return present(code, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.testEventValueMissing',
    });
    if (code === SESSION_TRIGGER_PROJECT_MISMATCH) return present(code, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.placementRequiresSessionMachine',
    });
    if (code === PROFILE_UPGRADE_REQUIRED_V1) return describeWorkflowTargetUnavailableProblem({ reason: 'profile_unavailable', errorCode: code });
    if (code === 'invalid_parameters') return present(null, { ...GENERIC_RUN_FAILURE, messageKey: 'pluginRuntime.invalidParameters' });
    if (code === 'claude_sdk_stream_error' || code === 'claude_error_during_execution') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'errors.agentStoppedWithError',
    });
    const resultContractFailure = describeWorkflowResultContractFailure(code);
    if (resultContractFailure !== null) return { ...present(null, GENERIC_RUN_FAILURE), message: resultContractFailure };
    if (UNREADABLE_REPORT_CODES.has(code)) return { ...present(null, GENERIC_RUN_FAILURE), message: describeRecordedReadingCode(code) };
    if (code === 'broker_operation_unavailable') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.triggers.custody.refusals.savedKeyUnusable',
    });
    if (code === 'broker_permission_unconfirmed') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'standingPermissions.pausedProblem',
    });
    if (code === 'code_step_timeout') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.recovery.stepTimedOut',
    });
    if (code === WORKFLOW_STEP_STOPPED_BY_PERSON) return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.recovery.stoppedByPerson',
    });
    if (code === 'self_target') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.recovery.selfTarget',
    });
    if (code === 'deployment_unavailable') return {
        ...present(null, GENERIC_RUN_FAILURE),
        message: t('workflows.problem.deploymentEnvironmentUnavailable', { machine: machineLabel?.trim() || null }),
    };
    if (code === 'deployment_invalid') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.deploymentInvalid',
    });
    const ownerChange = describeWorkflowEnvironmentOwnerChange(code, recordedMessage);
    if (ownerChange) return { ...present(null, GENERIC_RUN_FAILURE), message: ownerChange };
    const otherPersonRefusal = readOtherPersonRefusalForViewV1(recordedMessage);
    if (otherPersonRefusal) return { ...present(null, GENERIC_RUN_FAILURE), message: otherPersonRefusal };
    const signInRefusal = describeWorkflowStepSignInRefusal(code, recordedMessage) ?? describeWorkflowAccessRefusal(code, recordedMessage);
    if (signInRefusal) return { ...present(null, GENERIC_RUN_FAILURE), message: signInRefusal };
    if (code === WORKFLOW_ENCRYPTED_REMOTE_SESSION_REQUIRES_OWN_LEAD_V1 || code === WORKFLOW_API_TOKEN_REMOTE_SESSION_REQUIRES_LEAD_V1) {
        const { key } = WORKFLOW_REMOTE_SESSION_START_REFUSAL_COPY[code];
        return { ...present(code, GENERIC_RUN_FAILURE), message: t(key) };
    }
    // A start by itself found no Agent to work with.
    if (code === 'selectionRequired') return present(null, { ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.preExecution.engineUnavailable' });
    const checkoutRefusal = presentSavedCheckoutRefusal(code);
    if (checkoutRefusal) return { ...present(null, GENERIC_RUN_FAILURE), message: checkoutRefusal };
    const workspaceProblem = describeWorkflowWorkspaceProblem(code);
    if (workspaceProblem) return workspaceProblem;
    if (code === 'machine_isolation_sandbox_unavailable') return {
        ...present(null, GENERIC_RUN_FAILURE),
        message: t('machineDetailPage.isolation.outcome.unavailable', { machine: machineLabel ?? t('machine.thisMachineInSentence') }),
    };
    if (code === 'plugin_action_execution_placement_unavailable') {
        return describeWorkflowTargetUnavailableProblem({ reason: 'action_unavailable' });
    }
    if (code === 'saved_secret_unavailable') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: readWorkflowOperationProblemCopyV1(code).key,
    });
    if (isWorkflowOperationErrorCode(code)) return describeWorkflowOperationProblem(code);
    if (code === WORKFLOW_RUN_REQUESTER_MACHINE_ACCESS_REDUCED_V1) return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.requesterMachineAccessReduced',
    });
    const replayRefusal = REPLAY_REFUSAL_COPY[code];
    if (replayRefusal) return present(null, { ...GENERIC_RUN_FAILURE, messageKey: replayRefusal });
    if (code === 'database_finding_trigger_changed') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.databaseFindingTriggerChanged',
    });
    if (code === 'prompt_doc_not_found') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'artifacts.promptNotFound',
    });
    if (code === 'project_script_not_found') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.projectScriptNotFound',
    });
    if (code === 'database_finding_unreadable') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.databaseFindingUnreadable',
    });
    if (code === 'database_finding_filtered') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.databaseFindingFiltered',
    });
    if (code === 'credential_scope_denied') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.recovery.starterAccessEnded',
    });
    if (code === 'invalid_template') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'automations.detail.runDetail.invalidTemplate',
    });
    if (code === 'connected_service_run_materialization_blocked') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.preExecution.connectedAccountPreparationBlocked',
    });
    if (code === 'automation_resource_consent_required') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.automationResourceConsentRequired',
    });
    if (code === 'offline_delivery_requires_home_custody') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.scheduledDeliveryStopped',
    });
    if (code === 'hosted_worker_use_not_allowed' || code === 'secret_requires_home_managed_storage'
        || code === 'binding_not_found') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.scheduledKeyNotAllowed',
    });
    // Also raised by a computer that holds the key, when one item can't be opened.
    if (code === 'artifact_encryption_material_unavailable' || code === 'encryption_material_unavailable') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.encryptedContentUnavailable',
    });
    if (code === 'machine_access_withdrawn' satisfies SessionLifecycleStateReason) return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'session.machineNoLongerAvailable',
    });
    // A step of a Workflow opens no Crew, whatever Session it runs beside.
    if (code === 'crew_row_unavailable') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'crews.memberNotFromWorkflow',
    });
    if (code === 'session_reply_timeout') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.sessionReplyTimedOut',
    });
    if (code === SESSION_HOST_LOST_TURN_ISSUE_CODE || code === 'workflow_step_stopped_with_daemon') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'session.transcriptTurnEnd.cutOff',
    });
    if (code === 'socket_connect_timeout') return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'workflows.problem.homeConnectionTimedOut',
    });
    const authorship = describeWorkflowSavedContentAuthorshipProblem(code);
    if (authorship !== null) return authorship;
    if (code === WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1) return {
        ...present(null, GENERIC_RUN_FAILURE),
        message: t('workflows.waiting.projectMissing', { machine: machineLabel ?? t('machine.thisMachineInSentence') }),
    };
    if (code === WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1) return present(null, {
        ...GENERIC_RUN_FAILURE, messageKey: 'errors.workflowTriggerTargetSaveRequired',
    });
    const cause = formatApprovalDecisionFailureLabel(code) ?? describeMachinePoolRefusal(code)
        ?? presentSessionStartupFailureCause(code) ?? describeActionExecutionPrerequisite(code)?.message
        ?? describeComputerNotReady(code) ?? describeNotificationAttachmentRefusal(code);
    return cause ? { ...present(null, GENERIC_RUN_FAILURE), message: cause } : null;
}

export function describeWorkflowScmFailure(code: string, message: string | null, actionId: string | undefined): string | null {
    if (!message || actionId === undefined || !isScmActionIdV1(actionId)) return null;
    return getScmUserFacingError({ errorCode: ScmOperationErrorCodeSchema.safeParse(code).data, error: message, fallback: message });
}

/** Why a step stopped, for a surface that has room for one sentence: its known cause, its own words, or that this step didn't finish. Never its code. */
export function describeWorkflowStepStop(
    reason: NonNullable<WorkflowProgressEnvelopeV1['reason']>, stepName: string | null, actionId?: string,
): string | undefined {
    const text = describeWorkflowStepEnding({ reason })
        ?? describeKnownWorkflowRunFailure(reason.code, reason.message)?.message
        ?? describeWorkflowScmFailure(reason.code, reason.message === reason.code ? null : reason.message ?? null, actionId);
    if (text) return text;
    return resolveActionExecutionFailureMessage({
        ok: false, errorCode: reason.code, error: reason.message ?? reason.code, failureCause: reason.failureCause,
    }, reason.message !== reason.code && reason.message
        || (stepName ? t('workflows.run.failedStepOnlySentence', { step: stepName }) : '')) || undefined;
}

/**
 * A failed step's reason for a surface that shows only the step's result (a Design panel's variant): the Action's own
 * reading first, then what stopped its Agent. Session causes belong here, never in the shared Action failure owner.
 */
export function presentWorkflowStepFailure(failure: PluginUiActionFailureV1): PluginUiActionFailurePresentationV1 {
    const runFallback = failure.errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED
        ? undefined : describeKnownWorkflowRunFailure(failure.errorCode, failure.error)?.message;
    const presentation = presentActionExecutionFailure(failure, runFallback);
    const ownerChange = describeWorkflowEnvironmentOwnerChange(failure.errorCode, failure.error);
    return ownerChange ? { ...presentation, reason: ownerChange } : presentation;
}

/**
 * Why a missed Run was missed, without restating that it was missed or what to do: for a surface whose heading
 * already says "Missed on …" and states its own instruction (a spent one-time trigger's History, R12 M12).
 */
export function formatWorkflowRunMissedCause(run: Pick<WorkflowRunSummaryV1, 'state' | 'errorCode'>): string | null {
    if (run.state !== 'missed') return null;
    return run.errorCode === 'machine_offline' ? t('workflows.triggers.once.missedCauseOffline')
        : run.errorCode === 'machine_presence_at_due_unavailable' ? t('workflows.triggers.once.missedCauseUnavailable') : null;
}

/** The same typed refusal is shown for an Action and a persisted invocation failure. */
export function formatWorkflowReasonDetails(details: WorkflowReasonDetailsV1): string {
    if ('kind' in details) return t('workflows.triggers.checks.startRefused', {
        workflow: details.name ?? t('workflows.triggers.checks.aCheckLead'),
    });
    if (details.code === 'ACP_CATALOG_UNAVAILABLE') return t('workflows.recovery.ownAgentUnavailable', { agent: readAcpDefinitionDisplayIdV1(details.definitionId) });
    if (details.code === POOL_WITHOUT_ACCOUNT) return t('connectedServices.diagnostics.body.no_eligible_group_member');
    return details.code === 'provider_secret_missing'
        ? presentMissingPresetSecret(details.missingPresetSecret)
        : t(`workflows.problem.conversationChecks.${details.reason}`);
}

/** The browser's own reason for not opening a page, as a Workflow step records it (`net::ERR_…`), by what a person can tell apart. */
const PAGE_NOT_OPENED_KEYS = [
    [/^net::ERR_CONNECTION_REFUSED$/, 'workflows.recovery.pageNotOpened.refused'],
    [/^net::ERR_NAME_(NOT_RESOLVED|RESOLUTION_FAILED)$/, 'workflows.recovery.pageNotOpened.unknownAddress'],
    [/^net::ERR_(CONNECTION_(RESET|CLOSED|ABORTED)|EMPTY_RESPONSE)$/, 'workflows.recovery.pageNotOpened.cut'],
    [/^net::ERR_(CERT|SSL)_/, 'workflows.recovery.pageNotOpened.notSecure'],
    [/^net::ERR_(CONNECTION_)?TIMED_OUT$|^navigation_timeout$/, 'workflows.recovery.pageNotOpened.timedOut'],
    [/^navigation_download$/, 'workflows.recovery.pageNotOpened.download'],
    [/^net::ERR_/, 'workflows.recovery.pageNotOpened.notOpened'],
] as const;

function describeWorkflowPageNotOpened(cause: ActionFailureCauseV1 | undefined, execution: WorkflowProgressEnvelopeV1['execution']): string | null {
    const recorded = cause === undefined ? undefined
        : 'nativeErrorCode' in cause && cause.nativeErrorCode || 'nativeErrorReason' in cause && cause.nativeErrorReason || undefined;
    const key = recorded === undefined ? undefined : PAGE_NOT_OPENED_KEYS.find(([pattern]) => pattern.test(recorded))?.[1];
    return key === undefined ? null : t(key, { address: readWorkflowPageAddress(execution) });
}

/** The page a Browser step was to open, without its query: that part can carry a sign-in. */
function readWorkflowPageAddress(execution: WorkflowProgressEnvelopeV1['execution']): string | null {
    if (execution?.kind !== 'action') return null;
    const { url, target } = execution.input;
    const address = typeof url === 'string' ? url : isJsonObject(target) && typeof target.url === 'string' ? target.url : null;
    return address !== null && /^https?:\/\//i.test(address) ? formatBrowserDisplayUrl(address.replace(/[?#].*$/s, '')) : null;
}

/**
 * What a step's own record says beyond its code: a Code step that ran out of time and may have changed something, a page
 * the browser couldn't open, a question only a person may answer, an answer whose question was closed or replaced, or a delegation whose Session could not resume.
 */
export function describeWorkflowStepEnding(progress: Pick<WorkflowProgressEnvelopeV1, 'reason' | 'execution' | 'result'>): string | null {
    const { reason, execution, result } = progress;
    if (execution?.kind === 'action' && execution.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
        const send = SessionMessageSendResultV1Schema.safeParse(result).data;
        if (send?.status === 'failed' && send.code === 'resume_failed' && send.errorDetail) {
            const code = readSpawnSessionRefusalCode(send.errorDetail);
            const startup = presentSessionStartupFailureCause(code);
            if (startup) return startup;
            const pending = PendingActivationFailureDetailsV1Schema.safeParse({ reason: code }).data;
            if (pending) return presentSessionActivationFailure(pending).message;
            const runtimeReason = PendingActivationRuntimeFailureReasonV1Schema.safeParse(code).data;
            if (runtimeReason) return presentSessionActivationFailure({ reason: 'spawn-rejected', runtimeReason }).message;
        }
    }
    if (reason?.code === 'execution_run_target_unavailable' && isWorkflowSessionResumeFailure(result)) {
        return t('session.inactiveNotResumableNoticeTitle');
    }
    if (reason?.code === 'code_step_timeout') {
        // Code that ran out of time may already have changed something, so a retry is never called harmless.
        return reason.failureCause?.phase === WORKFLOW_CODE_TIMEOUT_PHASE_V1
            ? t('workflows.invocationState.outcome_uncertain') : t('workflows.recovery.stepTimedOut');
    }
    const pageNotOpened = describeWorkflowPageNotOpened(reason?.failureCause, execution);
    if (pageNotOpened !== null) return pageNotOpened;
    const questionRefusal = describeQuestionAnswerRefusal(reason?.failureCause?.errorCode);
    if (questionRefusal !== null) return questionRefusal;
    return reason?.code === 'stale' && execution?.kind === 'action' && isSessionAttentionResponseActionId(execution.actionId)
        ? t('workflows.recovery.answerCameTooLate') : null;
}

function isWorkflowSessionResumeFailure(result: WorkflowProgressEnvelopeV1['result']): boolean {
    const isSessionResumeFailure = (details: unknown) =>
        ExecutionRunStartFailureDetailsV1Schema.safeParse(details).data?.reason === 'session_resume_failed';
    if (isSessionResumeFailure(result)) return true;

    const outcomes = isJsonObject(result) ? result.perEngineOutcome : undefined;
    return Array.isArray(outcomes) && outcomes.length > 0 && outcomes.every(value => {
        const outcome = ReviewReviewerOutcomeV1Schema.safeParse(value).data;
        return outcome?.outcome === 'launch_failed' && outcome.errorCode === 'execution_run_target_unavailable'
            && isSessionResumeFailure(outcome.details);
    });
}

export function describeWorkflowActionInputFailure(progress: Pick<WorkflowProgressEnvelopeV1, 'blockKind' | 'reason' | 'validationIssues'>): string | null {
    if (progress.blockKind !== 'action' || progress.reason?.code !== 'invalid_input') return null;
    return formatWorkflowActionInputIssueFields(listWorkflowActionInputIssueFieldsV1(
        progress.validationIssues?.map(issue => issue.pointer) ?? [], 'action'));
}

function formatWorkflowActionInputIssueFields(fields: readonly string[]): string | null {
    return fields.length === 0 ? null
        : fields.map(field => t('workflows.issue.fieldInvalid', { field: formatWorkflowFieldLabel(field) })).join(' ');
}

export function formatWorkflowVisibilityTeamFailure(code: string | null | undefined): string {
    if (code === 'team_authentication_required') {
        return presentTeamEntryUnavailableReason('sso_required')?.body ?? t('session.access.authenticationRequired');
    }
    return isTeamAuthenticationFailureCode(code) ? presentTeamAuthenticationFailure(code).body
        : t('workflows.start.visibility.loadFailed');
}

/** Definition Save refusals can identify a step Action or an unreadable Team reference. */
export function readWorkflowSaveIssues(error: unknown): Readonly<{
    kind: 'steps' | 'fields';
    issues: readonly WorkflowValidationIssue[];
}> | null {
    if (!(error instanceof WorkflowActionError)) return null;
    const kind = error.code === 'target_unavailable' ? 'steps' : error.code === 'invalid_input' ? 'fields' : null;
    if (kind === null) return null;
    const { rawDetails } = error;
    if (!rawDetails || typeof rawDetails !== 'object' || !('issues' in rawDetails) || !Array.isArray(rawDetails.issues)) return null;
    const issues = rawDetails.issues.flatMap((value: unknown) => {
        const { data: issue } = WorkflowValidationIssueV1Schema.safeParse(value);
        if (issue?.code !== 'target_unavailable' || issue.severity !== 'error' || !issue.path) return [];
        return (kind === 'steps' ? Boolean(issue.blockId) : !issue.blockId && issue.path.startsWith('/')) ? [issue] : [];
    });
    return issues.length > 0 ? { kind, issues } : null;
}

function formatWorkflowSaveFieldSegment(segment: string): string {
    switch (segment) {
        case 'defaults': return t('workflows.editor.defaultsTitle');
        case 'profileId': return t('artifacts.teamReferences.kinds.preset');
        case 'roleId': return t('artifacts.teamReferences.kinds.role');
        default: return formatWorkflowFieldLabel(segment);
    }
}

export function formatWorkflowSaveFieldIssues(issues: readonly WorkflowValidationIssue[]): string {
    return [
        t('artifacts.teamReferences.title'),
        ...issues.map(issue => {
            const field = issue.path.slice(1).split('/').map(segment =>
                formatWorkflowSaveFieldSegment(segment.replaceAll('~1', '/').replaceAll('~0', '~'))).join(' · ');
            return t('workflows.page.saveStatus.compareFieldOf', { part: issue.message, field });
        }),
    ].join('\n');
}

/** Convenience for the surfaces that show one sentence rather than a state card. */
export function formatWorkflowProblemMessage(error: unknown, scope?: 'start' | 'schedule'): string {
    return resolveWorkflowProblemPresentation(error, scope).message;
}

/**
 * The Workflow capability is not available on this server.
 *
 * This is not a failed read, and the load-failure copy the gate borrowed both
 * misdescribed it and invited a retry that could never succeed.
 */
export function resolveWorkflowsUnavailablePresentation(): WorkflowProblemPresentation {
    return {
        code: null,
        title: t('workflows.unavailable.title'),
        message: t('workflows.unavailable.body'),
        repair: 'none',
        repairLabel: null,
        accessibilitySemantics: 'status',
    };
}

/** Present the closed reply refusal without reclassifying its recovery eligibility. */
export function describeWorkflowReplyHandoffProblem(code: string | null): string | null {
    const refusal = AutomationReplyHandoffBlockedCodeV1Schema.safeParse(code);
    if (!refusal.success) return null;
    switch (refusal.data) {
        case 'history_not_readable':
        case 'encryption_setup_required':
        case 'waiting_for_keys':
            return describeWorkflowOperationProblem(refusal.data).message;
        case 'actionUnavailable':
            return t('pluginRuntime.actionUnavailable');
        case 'actionExecutionFailed':
        case 'retryExhausted':
            return t('pluginRuntime.actionFailed');
        case 'targetMismatch':
            return t('pluginRuntime.actionStale');
        case 'targetUnavailable':
            return describeWorkflowOperationProblem('target_unavailable').message;
        case 'invalidRequest':
        case 'invalidCustodyRequest':
            return t('pluginRuntime.invalidParameters');
        case 'unauthorizedCaller':
            return t('session.startFailure.cause.permission_denied');
        case 'contractIncompatible':
        case 'contractInvalid':
            return t('automations.detail.runMeta.replyHandoffUnrecoverableTitle');
        case 'immutableHandoffInvalid':
        case 'materialUnavailable':
        case 'payloadInvalid':
        case 'contentInvalid':
        case 'modeMismatch':
        case 'bindingMismatch':
        case 'legacyUnsupported':
            return t('workflows.contentUnavailable');
    }
}
