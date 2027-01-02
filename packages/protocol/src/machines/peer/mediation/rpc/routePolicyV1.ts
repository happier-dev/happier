import { RPC_INTERNAL_METHOD_FAMILIES } from '../../../../rpc/methodDescriptors.js';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '../../../../rpc/methods.js';
import { MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1 } from '../../../../actions/specs/machineVitalsActionIdsV1.js';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_PLAN_OFFER_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '../../../../actions/actionIds.js';
import { SESSION_WORKSPACE_RETURN_ACTION_IDS_V1, SESSION_WORKSPACE_RETURN_WRITE_SCOPED_ACTION_IDS_V1,
  SESSION_WORKSPACE_RETURN_CAPTURE_ACTION_ID_V1 } from '../../../../actions/sessionWorkspaceReturnActionIdsV1.js';
import { readSessionActionChildCreationRpcEffectV1 } from '../../../../sessions/creation/sessionCreationActionIdsV1.js';
import { PET_IMPORT_ACTION_ID_V1 } from '../../../../actions/actionIdsPetsV1.js';
import { PET_DAEMON_RPC_METHODS } from '../../../../pets/daemonRpc.js';
import { isApprovalWithdrawalDecisionV1 } from '../../../../actions/presentUserApprovalAuthority.js';
import { isProjectWorkspaceSyncPreparationActionV1, PROJECT_SETUP_SET_ACTION_ID_V1, readProjectSetupSetChildRpcEffectV1 } from '../../../../actions/projectActionIdsV1.js';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2 } from '../../../../actions/operations/methodsV1.js';
import { ACTION_OPERATION_GET_ACTION_ID_V1, ACTION_OPERATION_TASK_RESPOND_ACTION_ID_V1, PROJECT_EXECUTION_OUTPUT_COPY_ACTION_ID_V1,
  PROJECT_EXECUTION_OUTPUT_READ_ACTION_ID_V1 } from '../../../../actions/operations/actionIdsV1.js';
import { RPC_METHODS, SESSION_RPC_METHODS } from '../../../../rpc/methods.js';
import { readSignedSideQuestionSessionRpcActionId, readSignedSessionRpcActionIdV1, resolveSocketRpcSessionAuthorization } from '../../../../rpc/socketSessionAuthorization.js';
import { MachineLiveStreamRelayCapsV1Schema, type MachineLiveStreamRelayCaps } from '../stream/v1.js';
import { MACHINE_NATIVE_SECRET_SOURCE_ACCESS_POLICY_V1, resolveMachineRpcGovernance, type MachineRpcGovernanceClassification } from './governanceV1.js';
import { MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD } from '../../../managed/actionIdsV1.js';
import { MANAGED_MACHINE_ACTION_IDS_V1, SESSION_AGENT_READINESS_CHILDREN_V1, readSessionAgentReadinessChildActionV1 } from '../../../managed/actionIdsV1.js';
export { readSessionAgentReadinessChildActionV1 } from '../../../managed/actionIdsV1.js';
import type { ExternalActionExecutionAuthorizationV1, ReviewedActionChildHttpProofV1 } from '../../../../actions/externalActionApi.js';
import { PROJECT_FINITE_ACTION_RPC_METHODS_V1 } from '../../../../actions/projectActionIdsV1.js';
import { PROJECT_DEFINITION_ACTION_RPC_METHODS_V1 } from '../../../../actions/projectDefinitionActionIdsV1.js';
import { USAGE_SOURCE_ACTION_IDS, USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID } from '../../../../usage/usageSourcesActionIdsV1.js';
import { LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS } from '../../../../local/services/actionIdsV1.js';
import { ACTION_INVOKE_ACTION_ID_V1, isExecutionRunPreflightActionIdV1, isMachineAgentInventoryReadActionIdV1, isWorkspaceSyncConflictInspectActionIdV1, isWorkspaceSyncConflictResolveActionIdV1, isWorkspaceSyncRelationshipWriteActionId, readMachineAgentSignInOperationV1, WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS, type WorkflowActionIdV1 } from '../../../../actions/actionIds.js';
import { isScmActionIdV1, MACHINE_AGENT_INSTALL_LIST_ACTION_ID_V1, MANAGED_SESSION_HOOKS_ACTION_ID_V1, SESSION_SUBAGENTS_CONTROL_ACTION_ID, type ActionId } from '../../../../actions/actionIds.js';
import { AGENT_SIGN_IN_PREPARE_RPC_METHOD, AGENT_SIGN_IN_STATUS_RPC_METHOD } from '../../../../daemon/agentSignInMethods.js';
import { CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD, CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD } from '../../../../rpc/methods.js';
import { CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION } from '../../../../connect/configurationActionIdsV1.js';
import { CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1, CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1 } from '../../../../connect/configurationActionIdsV1.js';
import { isApprovalDecisionReviewerBindingV1 } from '../../../../actions/externalActionBindingAuthority.js';
import { BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, isBotTemplateCopyOrUpdateActionIdV1 } from '../../../../bots/templates/botTemplateActionIdsV1.js';
import { isProviderActionIdV1, resolveProviderActionRpcEffectV1 } from '../../../../providers/providerActionIdsV1.js';
import { readRequesterProviderMachineActionRoleV1 } from '../../../../providers/providerActionOwnershipV1.js';
import { MCP_SERVER_TEST_ACTION_ID_V1 } from '../../../../mcp/servers/serverActionIdsV1.js';
import { PROJECT_WORKER_STATUS_ACTION_ID_V1 } from '../../../../actions/specs/projectWorkersActionIdsV1.js';
import { LOCAL_HISTORY_READ_ACTION_IDS, LOCAL_HISTORY_WRITE_ACTION_IDS } from '../../../../actions/specs/localHistoryActionIdsV1.js';

import { CREW_UPDATE_ACTION_ID_V1 } from '../../../../sessions/crews/crewActionIdsV1.js';

const WORKFLOW_RUN_START_METHOD = 'workflow.run.start' satisfies WorkflowActionIdV1;
/** Applies review suggestions to files of one checkout: a repository write like commit (Coordination 2026-11-26 12:32Z). */
const SCM_SUGGESTION_APPLY_METHOD = 'scm.suggestion.apply' satisfies ActionId;

export type { MachineRpcGovernanceClassification } from './governanceV1.js';

export type MachineRpcMethod =
  | typeof CREW_UPDATE_ACTION_ID_V1
  | (typeof LOCAL_HISTORY_READ_ACTION_IDS)[number]
  | (typeof LOCAL_HISTORY_WRITE_ACTION_IDS)[number]
  | typeof SESSION_WORKSPACE_RETURN_ACTION_IDS_V1[number]
  | (typeof PROJECT_DEFINITION_ACTION_RPC_METHODS_V1)[keyof typeof PROJECT_DEFINITION_ACTION_RPC_METHODS_V1]
  | (typeof RPC_METHODS)[keyof typeof RPC_METHODS]
  | (typeof SESSION_RPC_METHODS)[keyof typeof SESSION_RPC_METHODS]
  | (typeof ACTION_OPERATION_RPC_METHODS_V1)[keyof typeof ACTION_OPERATION_RPC_METHODS_V1]
  | (typeof ACTION_OPERATION_RPC_METHODS_V2)[keyof typeof ACTION_OPERATION_RPC_METHODS_V2]
  | typeof WORKFLOW_RUN_START_METHOD
  | typeof SCM_SUGGESTION_APPLY_METHOD
  | typeof ACTION_INVOKE_ACTION_ID_V1
  | typeof CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD
  | typeof CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD
  | typeof CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD
  | typeof AGENT_SIGN_IN_STATUS_RPC_METHOD
  | typeof AGENT_SIGN_IN_PREPARE_RPC_METHOD
  | (typeof WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS)[keyof typeof WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS];

export type EphemeralRunnerMachineRpcAuthority =
  | 'readTranscript'
  | 'submitAgentInput'
  | 'manageAccess'
  | 'stopSession'
  | 'followSourceKeyPreparation'
  /**
   * The closed server-origin public Action dispatch. Unlike the Session
   * authorities beside it, the caller is the Home relaying an Account-minted
   * invocation authority, so the Runner receiver proves server origin and its
   * own placement rather than a Session capability.
   */
  | 'externalActionDispatch';

export type MachineRpcRouteClass = 'server_required' | 'direct_ephemeral';

export type MachineRpcServerRequiredReason =
  | 'unclassified' | 'durable_session_write' | 'transcript_write'
  | 'pending_queue' | 'server_sequence_assignment' | 'reconnect_catch_up'
  | 'cross_device_fanout' | 'auth' | 'sharing' | 'billing'
  | 'automation' | 'account_change' | 'server_persistence'
  | 'destructive_or_recovery_mutation' | 'ambiguous';

// server_required covers durable/transcript/pending_queue/sequence/auth/sharing/billing/automation/account/fanout methods.

export type MachineRpcRoutePolicyScopeV1 = Readonly<{
  accountRequired: boolean;
  machineRequired: boolean;
  serverRequired: boolean;
}>;

export type MachineRpcRouteRelayFallbackPolicyV1 = Readonly<{
  /**
   * Legacy Machine-RPC fallback classification. This is not a
   * `PeerFlowKindV1` and never admits or identifies a `voice_media` tunnel.
   */
  flowKind: 'daemon_voice_audio';
  defaultSharedServerMode: 'disabled';
  authorizationRequired: boolean;
  relayCapsRequired: boolean;
  meteringRequired: boolean;
  lifecycleReceiptRequired: boolean;
  capProfile: 'machine_live_stream_relay_caps_v1';
}>;

export type MachineRpcRoutePolicyV1 = Readonly<{
  method: string;
  routeClass: MachineRpcRouteClass;
  rationale: string;
  ownerPacket: 'PMS-5';
  rpcClassification: MachineRpcGovernanceClassification;
  actionSpecId?: string;
  /** Agent Machine limit of a method without an Action; a row with an Action uses that Action's fact. */
  agentMachineReach?: 'drive' | 'outside';
  /** Machine permission only; Session, Source, root and work custody remain additional checks. */
  sharedMachineAccess: 'use' | 'manage' | 'custodian_only';
  /** Non-custodian effects require the exact daemon enforce-or-refuse capability. */
  requesterExecutionIsolationRequired?: true;
  scope: MachineRpcRoutePolicyScopeV1;
  serverRequiredReason?: MachineRpcServerRequiredReason;
  relayFallback?: MachineRpcRouteRelayFallbackPolicyV1;
  /**
   * Session authority a restricted Runner principal must hold to reach this
   * method through the reusable Machine services installed in a Runner. This
   * augments the ordinary route class: it does not make the method direct, and
   * a row without it is unreachable for a Runner principal.
   */
  ephemeralRunnerAuthority?: EphemeralRunnerMachineRpcAuthority;
}>;

export { MACHINE_NATIVE_SECRET_SOURCE_ACCESS_POLICY_V1 } from './governanceV1.js';

export type MachineRpcRelayFallbackDeploymentKind = 'shared_server' | 'self_hosted';

export const DAEMON_VOICE_AUDIO_RELAY_CAP_PROFILE_ID = 'machine_live_stream_relay_caps_v1';
export const VOICE_MEDIA_RELAY_TUNNEL_ID_PREFIX = 'voice-media:';

export function createVoiceMediaRelayTunnelId(input: Readonly<{
  machineId: string;
  requestId: string;
}>): string {
  return `${VOICE_MEDIA_RELAY_TUNNEL_ID_PREFIX}${input.machineId}:${input.requestId}`;
}

export function isVoiceMediaRelayTunnelId(tunnelId: string): boolean {
  return tunnelId.startsWith(VOICE_MEDIA_RELAY_TUNNEL_ID_PREFIX)
    && tunnelId.length > VOICE_MEDIA_RELAY_TUNNEL_ID_PREFIX.length;
}

export type MachineRpcRelayFallbackDecision = Readonly<
  | {
    ok: true;
    routeKind: 'server_relay';
    caps: MachineLiveStreamRelayCaps;
    policy: MachineRpcRouteRelayFallbackPolicyV1;
  }
  | {
    ok: false;
    routeKind: 'server_relay';
    reasonCode: 'relay_fallback_not_supported' | 'relay_disabled_by_policy' | 'relay_caps_required' | 'invalid_relay_caps';
  }
>;

export type MachineRpcRoutePolicyValidationResult = Readonly<{
  ok: boolean;
  policies: readonly MachineRpcRoutePolicyV1[];
  missingMethods: readonly string[];
  unknownMethods: readonly string[];
  duplicateMethods: readonly string[];
  invalidMethods: readonly string[];
}>;

const DIRECT_EPHEMERAL_SCOPE: MachineRpcRoutePolicyScopeV1 = Object.freeze({ accountRequired: true, machineRequired: true, serverRequired: false });

const SERVER_REQUIRED_SCOPE: MachineRpcRoutePolicyScopeV1 = Object.freeze({ accountRequired: true, machineRequired: true, serverRequired: true });

function directEphemeral(
  method: MachineRpcMethod,
  rationale: string,
  sharedMachineAccess: MachineRpcRoutePolicyV1['sharedMachineAccess'],
  ephemeralRunnerAuthority?: EphemeralRunnerMachineRpcAuthority,
  requesterExecutionIsolationRequired?: true,
  relayFallback?: MachineRpcRouteRelayFallbackPolicyV1,
): MachineRpcRoutePolicyV1 {
  return {
    method,
    routeClass: 'direct_ephemeral',
    rationale,
    ownerPacket: 'PMS-5',
    ...resolveMachineRpcGovernance(method),
    sharedMachineAccess,
    scope: DIRECT_EPHEMERAL_SCOPE,
    ...(relayFallback ? { relayFallback } : {}),
    ...(ephemeralRunnerAuthority ? { ephemeralRunnerAuthority } : {}),
    ...(requesterExecutionIsolationRequired ? { requesterExecutionIsolationRequired } : {}),
  };
}

function serverRequired(
  method: MachineRpcMethod,
  serverRequiredReason: MachineRpcServerRequiredReason,
  rationale: string,
  sharedMachineAccess: MachineRpcRoutePolicyV1['sharedMachineAccess'],
  scope: MachineRpcRoutePolicyScopeV1 = SERVER_REQUIRED_SCOPE,
  ephemeralRunnerAuthority?: EphemeralRunnerMachineRpcAuthority,
  requesterExecutionIsolationRequired?: true,
): MachineRpcRoutePolicyV1 {
  return {
    method,
    routeClass: 'server_required',
    rationale,
    ownerPacket: 'PMS-5',
    ...resolveMachineRpcGovernance(method),
    sharedMachineAccess,
    scope,
    serverRequiredReason,
    ...(ephemeralRunnerAuthority ? { ephemeralRunnerAuthority } : {}),
    ...(requesterExecutionIsolationRequired ? { requesterExecutionIsolationRequired } : {}),
  };
}

function serverRequiredRows(
  methods: readonly MachineRpcMethod[],
  serverRequiredReason: MachineRpcServerRequiredReason,
  rationale: string,
  sharedMachineAccess: MachineRpcRoutePolicyV1['sharedMachineAccess'],
  scope?: MachineRpcRoutePolicyScopeV1,
  ephemeralRunnerAuthority?: EphemeralRunnerMachineRpcAuthority,
  requesterExecutionIsolationRequired?: true,
): readonly MachineRpcRoutePolicyV1[] {
  return methods.map((method) => (
    serverRequired(method, serverRequiredReason, rationale, sharedMachineAccess, scope, ephemeralRunnerAuthority, requesterExecutionIsolationRequired)
  ));
}

function actionSpecServerRequired(
  method: MachineRpcMethod,
  serverRequiredReason: MachineRpcServerRequiredReason,
  rationale: string,
  actionSpecId: string,
  sharedMachineAccess: MachineRpcRoutePolicyV1['sharedMachineAccess'],
  scope?: MachineRpcRoutePolicyScopeV1,
  requesterExecutionIsolationRequired?: true,
): MachineRpcRoutePolicyV1 {
  const { agentMachineReach: _methodFact, ...row } = serverRequired(method, serverRequiredReason, rationale, sharedMachineAccess, scope, undefined, requesterExecutionIsolationRequired);
  return { ...row, rpcClassification: 'action_spec_bound', actionSpecId };
}

/**
 * The Home relays one protected public Action to the exact selected Machine.
 * It stays server-required (the Home mints and binds the invocation authority)
 * and is reachable by a restricted Runner principal, which opens the request
 * with its own Machine content key and executes only inside its own Session.
 */
const EXTERNAL_ACTION_DAEMON_DISPATCH_ROUTE_POLICY: MachineRpcRoutePolicyV1 = Object.freeze({
  method: EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
  routeClass: 'server_required',
  rationale: 'Public Action dispatch carries a Home-minted invocation authority bound to the exact Machine and request envelope; it is server-origin only and never a direct machine route.',
  ownerPacket: 'PMS-5',
  rpcClassification: 'internal_only',
  sharedMachineAccess: 'use',
  scope: SERVER_REQUIRED_SCOPE,
  serverRequiredReason: 'auth',
  ephemeralRunnerAuthority: 'externalActionDispatch',
});

const DIRECT_EPHEMERAL_POLICIES = Object.freeze([
  ...SESSION_WORKSPACE_RETURN_WRITE_SCOPED_ACTION_IDS_V1.map(method => actionSpecServerRequired(method,
    'durable_session_write', 'Reviewed Project file return uses the Session owner and original controller.', method, 'use')),
  actionSpecServerRequired(SESSION_WORKSPACE_RETURN_CAPTURE_ACTION_ID_V1, 'auth',
    'The admitted Session read exports its retained project into requester private transfer staging.', SESSION_WORKSPACE_RETURN_CAPTURE_ACTION_ID_V1, 'use'),
  serverRequired(RPC_METHODS.DAEMON_SERVICE_HEALTH_DELIVER, 'auth',
    'Deliver one exact private C1 opening at its current controller under current same-Account Machine admission.', 'custodian_only') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINE_ADMIN_ACCESS_INSPECT, 'Exact-Machine unprivileged administrator-power observation.', 'use'),
  // Inspect runs the elevated native firewall CHECK and returns host network
  // facts; reachability is Machine-wide, so Manage (owner ruling 2026-10-31 Use scope).
  directEphemeral(RPC_METHODS.MACHINES_REACHABILITY_INSPECT, 'Exact-Machine demanded reachability observation and inert proposed-change preparation.', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_REACHABILITY_CONFIGURE, 'destructive_or_recovery_mutation',
    'Reviewed reachability configure applies through the exact target daemon with current Machine admission.',
    'machines.reachability.configure', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINE_ADMIN_ACCESS_SET, 'destructive_or_recovery_mutation',
    'Manage-reviewed administrator policy uses the target daemon metadata field writer and host reconciler.',
    'machines.setup.adminAccess.set', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_COMMAND_RUN, 'destructive_or_recovery_mutation',
    'Manage admits authored Machine commands; the target retains the original Action and requester execution custody.',
    'machines.command.run', 'manage', undefined, true) satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_EXEC, 'destructive_or_recovery_mutation',
    'Manage admits the exact reviewed Machine service command; native service custody and approval remain required.',
    'machines.services.exec', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_CONTROL, 'destructive_or_recovery_mutation',
    'Manage admits Machine service control; the target retains exact native generation and operation custody.',
    'machines.services.control', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_SCHEDULED_LIST, 'auth',
    'Native scheduled definitions use the existing custodian-only Machine inventory disclosure.', 'machines.scheduled.list', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_SCHEDULED_WATCH, 'auth',
    'Parked schedule observation retains native inventory custody and cancellation.', 'machines.scheduled.watch', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_LIST, 'auth',
    'Use observes the exact Machine service inventory; requester and Environment disclosure remain at the target.',
    'machines.services.list', 'use'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_DISCOVERY, 'auth',
    'Use discovers existing Machine services without changing saved observation intent.',
    'machines.services.discovery', 'use'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_DETAIL, 'auth',
    'Use observes one exact Machine service; native custody and Environment disclosure remain at the target.',
    'machines.services.detail', 'use'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_WATCH, 'destructive_or_recovery_mutation',
    'Manage saves Machine service observation intent; this is a metadata mutation, not a live stream return.',
    'machines.services.watch', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_ADOPT, 'destructive_or_recovery_mutation',
    'Manage adopts the reviewed watched project through canonical Environment creation and binding Actions.',
    'machines.services.adopt', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_SERVICE_UNWATCH, 'destructive_or_recovery_mutation',
    'Manage removes saved Machine service observation intent through the existing metadata writer.',
    'machines.services.unwatch', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_REBOOT, 'destructive_or_recovery_mutation',
    'Manage admits an explicit Machine reboot; maintenance and administrator authorization remain at the target.',
    'machines.reboot', 'manage') satisfies MachineRpcRoutePolicyV1,
  serverRequired(RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE, 'automation',
    'Exact Machine CLI update uses the capability owner’s requester-bound system task admission.',
    'manage', SERVER_REQUIRED_SCOPE, undefined, true),
  serverRequired(RPC_METHODS.MACHINES_DOCTOR_SNAPSHOT, 'auth',
    'Doctor reads the admitted Machine snapshot, projecting shared Use access at the daemon.', 'use'),
  serverRequired(RPC_METHODS.MACHINES_SECURITY_INSPECT, 'auth',
    'Use reads closed Machine security evidence. Repair retains the effect owner’s admission.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST, 'Daemon-local execution run registry read; no server persistence, transcript write, or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE, 'Nonce- and Home-bound exact-Machine Run currentness read for broker admission; no credential or durable proof.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_MEMORY_STATUS, 'Daemon-local memory worker status read with no mutation or server persistence.', 'custodian_only'),
  directEphemeral(RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE, 'Private human continuation consumes exact approval custody; ephemeral input is never receipted or replayed. Normal authenticated relay remains available.', 'use'),
  directEphemeral(MACHINE_NATIVE_SECRET_SOURCE_ACCESS_POLICY_V1.method, MACHINE_NATIVE_SECRET_SOURCE_ACCESS_POLICY_V1.rationale, MACHINE_NATIVE_SECRET_SOURCE_ACCESS_POLICY_V1.sharedMachineAccess),
  directEphemeral(RPC_METHODS.DAEMON_MEMORY_SETTINGS_GET, 'Daemon-local memory settings read with no account mutation.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS, 'Daemon-local voice inference worker status read.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_INFERENCE_MODELS_LIST, 'Daemon-local installed/available model list read.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_INFERENCE_MODELS_STATUS, 'Daemon-local model status read.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_SPEECH_CATALOG, 'Resolver-backed speech catalog read; SavedSecret material remains inside the daemon operation.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_EXTENSIONS_RELOAD_STATUS, 'Daemon-local extension reload status read.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_GET, 'Daemon-local npm registry profile read keeps private registry configuration inside the selected machine boundary.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_STATUS_GET, 'Daemon-local Agent session-hook status returns only portable installation state and diagnostics.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SETTINGS_GET, 'Daemon-local plugin settings read with no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SETTINGS_WATCH, 'Daemon-local plugin settings invalidation wait returns only revision and status with no setting values, server persistence, or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SECRET_STATUS, 'Daemon-local declared plugin-secret status projects only safe presence and revision through the current generation-bound custody service; no material, server persistence, or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_INVOCATION_LOGS_READ, 'Exact-machine bounded structured plugin-log read through the canonical daemon logger; no server persistence, new log store, or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE, 'Daemon-local, generation-leased Connected Account form option read derives one Action-declared select authorization and returns only bounded safe labels plus opaque exact account references; no durable form state, account enumeration, or server persistence.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ, 'Daemon-local read of one current Action\'s declared input/output schemas for its exact projected occurrence; no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_UI_ARTIFACT_BYTES_READ, 'Daemon-local installed plugin UI artifact byte read with no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_COMPOSER_REFERENCE_SEARCH, 'Daemon-local generation-leased composer-reference picker search returns bounded candidates through the canonical registered reference; no durable resolved context, server persistence, or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ, 'Daemon-local read of the current contributions to one mounted plugin target; no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ, 'Daemon-local generation-leased plugin resource snapshot read for a mounted plugin UI surface; no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_UI_CAPTURE_SOURCE_READ, 'Exact-Machine, occurrence-bound capture viewing metadata discovery; capture approval and stream admission remain at their existing owners, with no durable mutation or server fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_STORED_IMAGE_READ, 'Exact plugin occurrence Session READ-scoped image disclosure; no server persistence or mutation.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN, 'Daemon-local plugin resource invalidation subscription open; establishes one bounded daemon-side observer and returns its current digest without server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_NEXT, 'Daemon-local plugin resource invalidation long-poll; returns one bounded signal carrying no resource bytes, without server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_CLOSE, 'Daemon-local plugin resource invalidation subscription retirement with no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_STATUS, 'Exact-machine Voice diagnostics status reads private daemon-local retention state without mutation or server persistence.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_CHUNK, 'Exact-machine Voice diagnostics export reads a chunk from an already-authorized ephemeral download session.', 'custodian_only'),
  directEphemeral(RPC_METHODS.MACHINES_VITALS_GET, 'Machine-local vitals read; authorized viewers receive machine facts without server persistence.', 'use'),
  directEphemeral(RPC_METHODS.MACHINES_GUARD_GET, 'Machine-local requester-filtered guard view.', 'use'),
  directEphemeral(RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST, 'Machine-local requester-filtered Activity receipts.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_GUARD_WATCH, 'Machine-local parked guard view with current Use admission.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_GUARD_WARNINGS_WATCH, 'Current requester-filtered Guard warnings without planner demand.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH, 'Machine-local requester-filtered Activity watch; parks on durable appends without Guard demand.', 'use'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO, 'destructive_or_recovery_mutation', 'Manage restoration re-enters the original Action and its approval.', 'machines.guard.activity.undo', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_GUARD_IDLE_STOP_KEEP_RUNNING, 'Custodian cancels a current memory warning without editing policy.', 'use') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.MACHINES_GUARD_SESSION_CEILING_SET, 'destructive_or_recovery_mutation', 'Manage writes the Session owner’s ceiling override through its existing custody and live native scope.', 'machines.guard.sessionCeiling.set', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_RESOURCES_POLICY_SET, 'Manage resources policy edit; the daemon owns metadata compare-and-swap.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_ROLES_SET, 'Manage Machine roles edit; the daemon owns metadata compare-and-swap.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_ISOLATION_SET, 'Manage Machine isolation edit; the daemon owns reference validation and metadata compare-and-swap.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_OWNER_SHARE_CHANGE, 'Records an access change Home already saved, for somebody other than the owner whom the owner record names with Manage; the daemon owns metadata compare-and-swap.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_AGENT_ISOLATION_STATUS, 'Own execution protection read under exact requester Use admission; no provisioning or member roster.', 'use'),
  directEphemeral(RPC_METHODS.MACHINES_AGENT_ISOLATION_PREVIEW, 'Manage-admitted exact isolation effect review; no mutation or elevation.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_AGENT_ISOLATION_SET, 'Manage-admitted isolation policy and target-daemon reconciliation.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.MACHINES_VITALS_HISTORY_GET, 'Machine-local resource history read; samples remain on the machine.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_VITALS_WATCH, 'Machine-local parked vitals read with shared Use admission and no persisted relay state.', 'use'),
  directEphemeral(RPC_METHODS.MACHINES_PROCESSES_LIST, 'Machine-local requester-filtered process tree and owner totals.', 'use'),
  directEphemeral(RPC_METHODS.MACHINES_SERVICE_LOGS_READ, 'Bounded service logs; the target resolves the current service and Environment approval scope.', 'use'),
  directEphemeral(RPC_METHODS.MACHINES_PROCESSES_GET, 'Machine-local requester-admitted process detail.', 'use'),
  directEphemeral(RPC_METHODS.MACHINES_PROCESSES_CHECK, 'Fresh requester-admitted process identity and ownership check.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PROCESSES_WATCH, 'Machine-local parked process read with requester filtering and no persisted relay state.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_PROCESSES_WATCH_SCOPED_V1, 'Machine-local parked Session process read with requester filtering and no persisted relay state.', 'use'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_PROCESSES_STOP, 'destructive_or_recovery_mutation', 'Stop admitted owners through their canonical lifecycle controls.', 'machines.processes.stop', 'use'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_PROCESSES_START_AGAIN, 'destructive_or_recovery_mutation', 'Restart admitted work through its canonical lifecycle owner.', 'machines.processes.startAgain', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.MACHINES_PROCESSES_KILL, 'destructive_or_recovery_mutation', 'End reviewed requester-admitted process identities through their canonical owner.', 'machines.processes.kill', 'use'),
  actionSpecServerRequired(RPC_METHODS.MACHINES_PROCESSES_LEFT_BEHIND_CLEAN_UP, 'destructive_or_recovery_mutation', 'End only echoed and rechecked confirmed left-behind identities.', 'machines.processes.leftBehind.cleanUp', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_PATH_CAPACITY_GET, 'Read exact folder filesystem capacity through the Storage owner.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET, 'Machine-local Happier storage summary; category paths stay in authenticated Machine RPC and shared reads are filtered by the daemon.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST, 'Machine-local category items; the daemon discloses only session folders accessible to recipients.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_WATCH, 'Machine-local parked storage read; revision changes use the shared watch lifecycle without server persistence.', 'use'),
  ...LOCAL_HISTORY_READ_ACTION_IDS.map(id => directEphemeral(id, 'Manage read of native Agent history through Machine Storage.', 'manage')),
  ...LOCAL_HISTORY_WRITE_ACTION_IDS.map(id => actionSpecServerRequired(id, 'destructive_or_recovery_mutation',
    'Manage changes to native Agent history through its canonical Action.', id, 'manage')),
  actionSpecServerRequired(RPC_METHODS.DAEMON_STORAGE_SIZE_REFRESH, 'destructive_or_recovery_mutation', 'Explicit storage remeasurement through its canonical Action.', 'machines.storage.size.refresh', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_PILE_GET, 'Read this Account’s machine-local cleanup pile.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK, 'Recheck the requester-admitted storage item set without changing files.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST, 'Read Machine worktree facts through the storage owner.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST, 'Read Machine cleanup suggestions and Account-specific declined facts.', 'manage') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(RPC_METHODS.DAEMON_STORAGE_PILE_SET, 'destructive_or_recovery_mutation', 'Change the acting Account’s machine-local pile through its Action.', 'machines.storage.pile.set', 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE, 'destructive_or_recovery_mutation', 'Move reviewed, requester-admitted items through the sole storage apply owner.', 'machines.storage.trash.move', 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_STORAGE_DELETE_NOW, 'destructive_or_recovery_mutation', 'Permanently remove reviewed, requester-admitted items through the sole storage apply owner.', 'machines.storage.deleteNow', 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_STORAGE_TRASH_EMPTY, 'destructive_or_recovery_mutation', 'Empty admitted Trash entries through their category owner and Action admission.', 'machines.storage.trash.empty', 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_STORAGE_TRASH_RESTORE, 'destructive_or_recovery_mutation', 'Restore admitted entries through their original category owner.', 'machines.storage.trash.restore', 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_DECLINE, 'destructive_or_recovery_mutation', 'Remember authorized suggestion fingerprints for the acting Account.', 'machines.storage.suggestions.decline', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.DAEMON_STORAGE_SCAN_GET, 'Read Machine disk scan state and index pages.', 'manage') satisfies MachineRpcRoutePolicyV1,
  ...([
    [RPC_METHODS.DAEMON_STORAGE_SCAN_START, 'machines.storage.scan.start'],
    [RPC_METHODS.DAEMON_STORAGE_SCAN_CANCEL, 'machines.storage.scan.cancel'],
    [RPC_METHODS.DAEMON_STORAGE_SCAN_SKIP, 'machines.storage.scan.skip'],
    [RPC_METHODS.DAEMON_STORAGE_PROTECTED_ADD, 'machines.storage.protected.add'],
    [RPC_METHODS.DAEMON_STORAGE_PROTECTED_REMOVE, 'machines.storage.protected.remove'],
    [RPC_METHODS.DAEMON_STORAGE_DOCKER_PRUNE, 'machines.storage.docker.prune'],
  ] as const).map(([method, actionId]) => (actionSpecServerRequired(method, 'destructive_or_recovery_mutation',
    'Machine administration through its canonical Action owner.', actionId, 'manage') satisfies MachineRpcRoutePolicyV1)),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT, 'Daemon-local local-services inventory snapshot read with no server persistence or cross-device fanout.', 'use', 'readTranscript'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH, 'Daemon-local local-services inventory refresh with typed snapshot response and no server persistence or cross-device fanout.', 'use', 'submitAgentInput'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH, 'Daemon-local local-services inventory change long-poll; parks on the daemon-local inventory event producer and answers with one bounded typed snapshot or a no-change result, with no server persistence or cross-device fanout.', 'use', 'readTranscript'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT, 'Daemon-local local-services launcher snapshot read with no server persistence or cross-device fanout.', 'use', 'readTranscript'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT, 'Daemon-local local-services preview snapshot read with no server persistence or cross-device fanout.', 'use', 'readTranscript'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS, 'Daemon-local public-preview status read returns server-derived exposure state through an explicit machine/session/preview-bound snapshot without mutating exposure state.', 'use', 'readTranscript'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_COPY_URL, 'Daemon-local public-preview copy URL reads an already-active known public exposure URL without creating or inferring exposure state.', 'use', 'readTranscript'),
  directEphemeral(RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH, 'Daemon-local browser control command dispatch (human-owner navigate/reload/stop/close/setTarget on a daemon-authoritative view) routed to the shared control broker with typed validation and no durable server mutation or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_BROWSER_PAGE_PICTURE, 'Returns a private page picture from the managed Machine Browser with no durable server mutation or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE, 'Daemon-local present-user computer Action dispatch (target list/select, look, stop, hand back, privacy pane) to the computer owner with typed validation and no server persistence or cross-device fanout. Manage grants sight and control of the Machine desktop.', 'manage') satisfies MachineRpcRoutePolicyV1,
  directEphemeral(RPC_METHODS.DAEMON_COMPUTER_PERSONAL_ACTION_EXECUTE, 'Present-user Computer controls confined by the computer owner to the authenticated requester personal desktop. Use never grants the custodian display.', 'use', undefined, true),
  directEphemeral(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT, 'The installed source owner admits the authenticated viewer to an exact source occurrence before grant minting.', 'use', undefined, true),
  directEphemeral(RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_PERSONAL_RELAY_START, 'Start the existing capture relay only for the exact source and acting viewer in the signed Home admission. Older receivers lack this scoped method.', 'use', undefined, true),
  directEphemeral(RPC_METHODS.DAEMON_BROWSER_VIEW_LIST, 'Session-filtered browser view discovery projects the daemon control owner and live capture readiness without server persistence or mutation.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_BROWSER_VIEW_WATCH, 'Session-filtered browser discovery parks on native view membership changes at the same daemon control owner, with cancellation and no periodic reads.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_BROWSER_BRIDGE_STATUS_WATCH, 'Daemon-local bridge status from the existing personal-browser custodian owner, without server persistence or Session delegation.', 'use'),
  ...([RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES, RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIE_SOURCE_READ,
    RPC_METHODS.DAEMON_BROWSER_PROFILE_COOKIES_APPLY, RPC_METHODS.DAEMON_BROWSER_PROFILE_PASSKEYS_APPLY] as const).map(method => (directEphemeral(method,
      'Private native browser login exchange. Manage grants access to the Machine OS user and its browser stores.', 'manage') satisfies MachineRpcRoutePolicyV1)),
  directEphemeral(RPC_METHODS.DAEMON_BROWSER_DIAGNOSTICS_SNAPSHOT, 'Daemon-local browser diagnostics snapshot read with bounded redacted events and no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME, 'Reverse daemon->UI native-view recording frame capture request: the daemon asks the connected desktop UI to write one reference-only PNG frame from the Wry WebView it owns, bounded by the recording byte cap, with no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.UI_BROWSER_AUTOMATION_DISPATCH, 'Authenticated reverse daemon-to-UI execution of an approved automation action on the exact mounted browser view, with no server persistence.', 'use'),
  directEphemeral(RPC_METHODS.UI_ACTION_EXECUTE, 'Exact-Machine reverse delivery of an already admitted client Action to one connected app, with no server persistence or fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT, 'Daemon-local simulator preview snapshot read with no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_ACTION, 'Daemon-local simulator preview action dispatch with typed adapter validation and no durable server mutation.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_REGISTRIES_FETCH, 'Daemon registry fetch resolves Account sources without receiving credentials or source lists.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_GET, 'Daemon-local session-runner runtime status read with no server persistence or cross-device fanout.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_V2_GET, 'Daemon-local additive session-runner status read carrying only exact process-currentness evidence beside the unchanged V1 aggregate.', 'use'),
  directEphemeral(RPC_METHODS.SCM_BACKEND_DESCRIBE, 'Daemon-local source-control backend capability describe read.', 'use', undefined, true),
  directEphemeral(RPC_METHODS.SCM_WORKSPACE_WATCH, 'Daemon-local native workspace change observation; returns revision or unavailable facts and retains no repository content or server state.', 'use', undefined, true),
  directEphemeral(RPC_METHODS.CAPABILITIES_DESCRIBE, 'Daemon-local capability descriptor read.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_OPEN_OR_CREATE, 'Daemon-local private-preview openOrCreate mutates the machine-scoped preview registry and mints a BrowserViewTarget-bearing snapshot row.', 'use', 'submitAgentInput'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_REVOKE, 'Daemon-local private-preview revoke unregisters a machine-scoped preview registry row.', 'use', 'submitAgentInput'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_START, 'Daemon-local local-services launcher start can launch local service targets.', 'use', undefined, true),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_OPEN_PREVIEW, 'Daemon-local local-services launcher openPreview resolves and opens a local preview target.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_REGISTER_PREVIEW, 'Daemon-local local-services launcher registerPreview persists a private preview target.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_HISTORY_CLEAR, 'Daemon-local local-services launcher history clear mutates the daemon-owned launcher feed.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE, 'Daemon-mediated public-preview create can expose a local service through a public URL; server-side authorization is required.', 'use', 'manageAccess'),
  directEphemeral(RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_REVOKE, 'Daemon-mediated public-preview revoke terminates a public exposure; server-side authorization is required.', 'use', 'manageAccess'),
  directEphemeral(RPC_METHODS.DAEMON_BROWSER_CONTEXT_DISPATCH, 'Daemon-local browser context dispatch can capture, attach, clear, or annotate browser context through one typed runtime dispatcher.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_NPM_REGISTRY_PROFILES_MUTATE, 'Daemon-local npm registry profile mutation writes private machine configuration.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_INSTALL, 'Explicit Agent session-hook install mutates machine-local Agent configuration and rotates a scoped credential.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_DISABLE, 'Explicit Agent session-hook disable mutates machine-local Agent configuration.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_ENABLE, 'Explicit Agent session-hook enable mutates machine-local Agent configuration.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SESSION_HOOKS_UNINSTALL, 'Explicit Agent session-hook uninstall removes owned machine-local configuration and revokes its scoped credential.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SETTINGS_SET, 'Daemon-local plugin settings mutation writes machine-scoped configuration.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_COLLECTION_CANDIDATE_PREPARATION_EXECUTE, 'Daemon-owned Collection candidate preparation reads and stages the installed Account’s Collection data through exact trusted target callbacks.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SECRET_SET, 'Daemon-local declared plugin-secret creation or replacement mutates the selected machine custody through its current generation-bound service.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_SECRET_DELETE, 'Daemon-local declared plugin-secret deletion mutates the selected machine custody through its current generation-bound service.', 'manage'),
  serverRequired(RPC_METHODS.MACHINES_WORK_SUMMARY_GET, 'sharing',
    'Content-free Machine work summary requires current custodian or Manage admission at the Home.', 'manage') satisfies MachineRpcRoutePolicyV1,
  ...USAGE_SOURCE_ACTION_IDS.filter(id => id !== 'usage.sources.dismiss').map((method): MachineRpcRoutePolicyV1 => (serverRequired(method, 'account_change', 'Native source metadata and consent require the exact captured Account and current Machine installation.', 'custodian_only') satisfies MachineRpcRoutePolicyV1)),
  ...[MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD].map((method): MachineRpcRoutePolicyV1 => ({
    method, routeClass: 'server_required', rationale: 'Managed retention reads exact private guest activity and reversible drain through current Manage admission.',
    ownerPacket: 'PMS-5', rpcClassification: 'internal_only',
    sharedMachineAccess: 'manage', scope: SERVER_REQUIRED_SCOPE, serverRequiredReason: 'server_persistence',
  })),
  directEphemeral(RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE, 'Daemon-local structured-message action execution enters the canonical plugin action executor.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_CONFIGURE, 'Exact-machine Voice diagnostics configuration mutates private local retention policy.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_DELETE_ALL, 'Exact-machine Voice diagnostics delete-all destroys private retained artifacts and active export sessions.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_REVOKE_CAPTURE, 'Exact-machine Voice diagnostics revocation mutates local capture authorization.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_INIT, 'Exact-machine Voice diagnostics export init authorizes and opens an ephemeral download session.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_FINALIZE, 'Exact-machine Voice diagnostics export finalize closes an ephemeral download session.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_VOICE_DIAGNOSTICS_ARTIFACT_DOWNLOAD_ABORT, 'Exact-machine Voice diagnostics export abort closes an ephemeral download session.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START, 'Delivers a server-minted signed live-stream start request to the source daemon; the server verifies the echoed signed authorization.', 'manage'),
  directEphemeral(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_ALL, 'Daemon-local session-runner bulk restart mutates local runtime processes.', 'manage'),
] satisfies readonly MachineRpcRoutePolicyV1[]);

const DAEMON_VOICE_AUDIO_RELAY_FALLBACK_POLICY = Object.freeze({
  flowKind: 'daemon_voice_audio',
  defaultSharedServerMode: 'disabled',
  authorizationRequired: true,
  relayCapsRequired: true,
  meteringRequired: true,
  lifecycleReceiptRequired: true,
  capProfile: DAEMON_VOICE_AUDIO_RELAY_CAP_PROFILE_ID,
} satisfies MachineRpcRouteRelayFallbackPolicyV1);

const DAEMON_VOICE_AUDIO_DIRECT_METHODS = [
  RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_START,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_NEXT,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_INIT,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_CHUNK,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_FINALIZE,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_TRANSCRIBE,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_FINISH,
  RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_STATUS,
  RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_INIT,
  RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_CHUNK,
  RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_FINALIZE,
  RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE,
  RPC_METHODS.DAEMON_VOICE_SPEECH_SYNTHESIZE,
  RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_CHUNK,
  RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_FINALIZE,
] as const;

const DAEMON_VOICE_AUDIO_DIRECT_METHOD_SET = new Set<string>(DAEMON_VOICE_AUDIO_DIRECT_METHODS);

const DAEMON_VOICE_AUDIO_DIRECT_POLICIES = Object.freeze(
  DAEMON_VOICE_AUDIO_DIRECT_METHODS.map((method) => directEphemeral(
    method,
    'Daemon voice audio/control operation is daemon-local and direct-preferred; server relay fallback remains opt-in and requires signed authorization, relay caps, metering, and lifecycle receipts for remote web or native mobile clients without a direct route.',
    'use', undefined, undefined, DAEMON_VOICE_AUDIO_RELAY_FALLBACK_POLICY,
  )),
);



const PLUGIN_PERMISSION_GRANT_METHODS = [
  RPC_METHODS.PLUGIN_PERMISSION_GRANTS_LIST,
  RPC_METHODS.PLUGIN_PERMISSION_GRANTS_REQUEST,
  RPC_METHODS.PLUGIN_PERMISSION_GRANTS_GRANT,
  RPC_METHODS.PLUGIN_PERMISSION_GRANTS_REVOKE,
  RPC_METHODS.PLUGIN_PERMISSION_GRANTS_DISMISS_REQUEST,
] as const;

const REVIEW_COMMENT_METHODS = [
  RPC_METHODS.REVIEW_COMMENTS_CREATE,
  RPC_METHODS.REVIEW_COMMENTS_LIST,
  RPC_METHODS.REVIEW_COMMENTS_GET,
  RPC_METHODS.REVIEW_COMMENTS_TRANSITION,
  RPC_METHODS.REVIEW_COMMENTS_EDIT,
  RPC_METHODS.REVIEW_COMMENTS_REPLY,
  RPC_METHODS.REVIEW_COMMENTS_REDACT,
  RPC_METHODS.REVIEW_COMMENTS_SET_DISPOSITION,
  RPC_METHODS.REVIEW_COMMENTS_ATTACH_EVIDENCE,
  RPC_METHODS.REVIEW_COMMENTS_BULK_TRANSITION,
  RPC_METHODS.REVIEW_COMMENTS_CLAIM_PUBLICATION_DISPATCH,
] as const;

const SESSION_AUTH_CONTROL_METHODS = [
  SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_APPLY_GENERATION,
  SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_READ_RUNTIME_IDENTITY,
  SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION,
  SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_INSPECT,
  SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_START,
  SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_STOP,
  SESSION_RPC_METHODS.SESSION_AGENT_REALTIME_WATCH,
] as const;

const SESSION_USAGE_LIMIT_RECOVERY_CREDIT_METHODS = [
  RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT,
  SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT,
] as const;

export function isSessionUsageLimitResetCreditRpcMethodV1(method: string): boolean {
  return SESSION_USAGE_LIMIT_RECOVERY_CREDIT_METHODS.some(creditMethod => creditMethod === method);
}

/** Inbound transfer legs a restricted Runner reaches with input authority. */
const TRANSFER_CONTROL_INBOUND_METHODS = [
  RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE,
  RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT, RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_PREPARE, RPC_METHODS.DAEMON_DIRECT_TRANSFER_IMPORT_ABORT,
] as const;

/** Outbound transfer legs a restricted Runner reaches with read authority. */
const TRANSFER_CONTROL_OUTBOUND_METHODS = [
  RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
  RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE,
  RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK, RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE,
  RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT,
] as const;



/** Daemon-local mutations a restricted Runner reaches with input authority. */
const LOCAL_MUTATION_AGENT_INPUT_METHODS = [
  RPC_METHODS.DAEMON_TERMINAL_ENSURE,
  RPC_METHODS.DAEMON_TERMINAL_INPUT,
  RPC_METHODS.DAEMON_TERMINAL_RESIZE,
  RPC_METHODS.DAEMON_TERMINAL_CLOSE,
  RPC_METHODS.DAEMON_TERMINAL_RESTART,
  RPC_METHODS.DAEMON_TERMINAL_STREAM_INPUT,
  RPC_METHODS.WRITE_FILE,
  RPC_METHODS.DAEMON_FILESYSTEM_WRITE_FILE,
  RPC_METHODS.CREATE_DIRECTORY,
  RPC_METHODS.RENAME_PATH,
  RPC_METHODS.DELETE_PATH,
  RPC_METHODS.COPY_PATH,
] as const;



/** Ambiguous reads a restricted Runner reaches with transcript-read authority. */
const AMBIGUOUS_READ_RUNNER_READABLE_METHODS = [
  RPC_METHODS.DAEMON_TERMINAL_LIST,
  RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES,
  RPC_METHODS.DAEMON_TERMINAL_STREAM_ACK,
  RPC_METHODS.READ_FILE,
  RPC_METHODS.DAEMON_FILESYSTEM_READ_FILE,
  RPC_METHODS.LIST_DIRECTORY,
  RPC_METHODS.GET_DIRECTORY_TREE,
  RPC_METHODS.DAEMON_FILESYSTEM_GET_DIRECTORY_TREE,
  RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS,
  RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY,
  RPC_METHODS.STAT_FILE,
] as const;





const AUTOMATION_METHODS = [
  RPC_METHODS.DAEMON_MCP_SERVERS_TEST,
  RPC_METHODS.DAEMON_MCP_SERVERS_DETECT,
  RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
  RPC_METHODS.CAPABILITIES_INVOKE,
] as const;

const ACCOUNT_QUOTA_RECOVERY_METHODS = [
  RPC_METHODS.DAEMON_CONNECTED_SERVICE_QUOTA_RECOVERY_CREDIT_CONSUME,
] as const;

export const MACHINE_RPC_ROUTE_POLICIES = Object.freeze([
  // Native Connect uses the daemon custodian's Account credentials and secret
  // stores. Machine Manage does not grant authority over that Account.
  ...serverRequiredRows([
    CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
    CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD,
    CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
  ], 'auth', 'Native connected-account commands use the custodian Account credentials, secrets and connection persistence; shared Machine grants do not confer that Account authority.', 'custodian_only'),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_COMPACT, 'auth',
    'Manual compaction requires the requester Session input authority retained by the Session Action owner.',
    'session.compact', 'use'),
  { ...serverRequired(RPC_METHODS.UI_ACTION_CHILD_EXECUTE, 'auth',
    'Client Action children retain their admitted parent Session and server-stamped requester Account; they do not act as the Machine custodian.', 'use'),
    rpcClassification: 'internal_only'  } satisfies MachineRpcRoutePolicyV1,
  serverRequired(AGENT_SIGN_IN_PREPARE_RPC_METHOD, 'auth',
    'Shared Machine Use prepares a declared native login command; the terminal owner decides its execution placement.', 'use'),
  actionSpecServerRequired(AGENT_SIGN_IN_STATUS_RPC_METHOD, 'auth',
    'Shared Machine Use reads native sign-in state; the daemon projects identity from the admitted role before encrypting its reply.',
    'machines.agents.signIn.status', 'use'),
  actionSpecServerRequired(WORKFLOW_RUN_START_METHOD, 'auth',
    'Workflow Start requires current requester Machine admission before its Account-owned Run accepts work.', WORKFLOW_RUN_START_METHOD, 'use', undefined, true),
  serverRequired(RPC_METHODS.DAEMON_AGENTS_INSTALL_START, 'auth',
    'Use starts requester-scoped Agent install and update jobs; Machine uninstall remains Manage-only at the daemon, which alone sees the E2EE intent.', 'use') satisfies MachineRpcRoutePolicyV1,
  serverRequired(RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL, 'auth',
    'Use cancels only the admitted requester Account\'s Agent install jobs.', 'use') satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(ACTION_INVOKE_ACTION_ID_V1, 'auth',
    'Manage admits contributed Machine Actions, including native installation; requester Account custody and canonical Action approval remain at their existing owners.',
    ACTION_INVOKE_ACTION_ID_V1, 'manage'),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_AGENTS_INSTALL_READ,
    RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST,
  ], 'auth', 'Agent install jobs retain authenticated exact-Machine routing; configured definitions and job visibility require current requester Account admission, while reviewed install/update/uninstall effects remain owned by their public Actions.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_DEPLOYMENT_CHILD, 'auth',
    'Raw Deployment child execution requires Manage; verified composite roots retain their existing admitted Project authority.', 'manage') satisfies MachineRpcRoutePolicyV1,
  serverRequired(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, 'ambiguous',
    'Contribution registry projection admits cross-device Session creation and plugin surfaces; a Machine loopback advertisement does not establish client reachability, so read through the authenticated Home without an uncertain direct attempt.', 'use'),
  serverRequired(RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE, 'auth', 'Reverse contributed-Action execution reaches the answering UI through authenticated Home ingress; exact occurrence admission, Action policy and approval remain at the canonical front door.', 'use'),
  directEphemeral(RPC_METHODS.DAEMON_TEAM_CREDENTIAL_QUOTA_READ,
    'The recipient Machine serves shared quota over authenticated loopback or encrypted Machine RPC.', 'custodian_only'),
  directEphemeral(RPC_METHODS.DAEMON_DEPLOYMENT_VAULT_RECOVERY,
    'The backup Machine shows its own Account the Vault recovery phrase over authenticated loopback or encrypted Machine RPC.', 'custodian_only') satisfies MachineRpcRoutePolicyV1,
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET,
    RPC_METHODS.DAEMON_CONNECTED_SERVICE_POOL_SELECTION_GET_BATCH_V1,
  ], 'auth',
    'Pool selection observes the custodian Account group and private quota evidence through the current exact-Machine owner; shared Machine Use does not grant access to that Account data.', 'custodian_only'),
  ...serverRequiredRows([
    ACTION_OPERATION_RPC_METHODS_V1.list, ACTION_OPERATION_RPC_METHODS_V1.get,
    ACTION_OPERATION_RPC_METHODS_V2.list, ACTION_OPERATION_RPC_METHODS_V2.get,
  ], 'auth', 'Operation observation requires current exact-Machine admission and reads only the verified requester Account scope; V1 and V2 share the same custody owner.', 'use'),
  serverRequired(ACTION_OPERATION_RPC_METHODS_V1.cancel, 'auth', 'Operation cancellation requires current exact-Machine admission; the existing operation owner admits Stop only within the verified requester Account scope.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SERVICE_MOVE_START_CLAIM, 'auth', 'The SOURCE operation runner admits the exact requester-owned Move Start once, only while its coordinator is executing the Start phase.', 'use'),
  ...MANAGED_MACHINE_ACTION_IDS_V1.map((method): MachineRpcRoutePolicyV1 => ({
    method, routeClass: 'server_required', rationale: 'Managed-resource Actions require current Manage, exact installation and row admission before reviewed native effects.',
    ownerPacket: 'PMS-5', rpcClassification: 'action_spec_bound', actionSpecId: method,
    sharedMachineAccess: 'manage', scope: SERVER_REQUIRED_SCOPE, serverRequiredReason: 'auth',
  })),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_FILESYSTEM_CREATE_DIRECTORY, RPC_METHODS.DAEMON_FILESYSTEM_RENAME,
    RPC_METHODS.DAEMON_FILESYSTEM_DELETE, RPC_METHODS.DAEMON_FILESYSTEM_COPY,
  ], 'auth', 'Semantic filesystem mutations reuse the Runner filesystem service with current Session input authority; canonical Action approval and root admission remain required before effects.', 'use', undefined, 'submitAgentInput', true),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_FILESYSTEM_UPLOAD, RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD,
    RPC_METHODS.DAEMON_FILESYSTEM_TRANSFER_CANCEL,
  ], 'auth', 'Semantic filesystem Actions require verified requester Account and exact Machine ingress before their canonical approval, root and prepared-transfer owners admit effects.', 'use', undefined, undefined, true),
  ...DIRECT_EPHEMERAL_POLICIES,
  ...DAEMON_VOICE_AUDIO_DIRECT_POLICIES,
  actionSpecServerRequired(RPC_METHODS.DAEMON_WORKSPACE_FILES_EXEC, 'destructive_or_recovery_mutation',
    'Shell execution requires the approved Action and the originating Session workspace.', 'workspace.files.exec', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_APPLY, 'destructive_or_recovery_mutation', 'Replace and inverse restore require the reviewed file hash and canonical Action admission.', 'workspace.files.replace', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.DAEMON_LSP_RENAME_APPLY, 'destructive_or_recovery_mutation', 'Semantic rename requires reviewed hashes and its canonical Action admission.', 'code.rename.apply', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.DAEMON_LSP_FILE_RENAME_APPLY, 'destructive_or_recovery_mutation', 'File rename and importer edits require their canonical Action admission.', 'code.file.rename.apply', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.DAEMON_LSP_CODE_ACTION_APPLY, 'destructive_or_recovery_mutation', 'Server code actions require explicit mutation authority through their canonical Action.', 'code.codeAction.apply', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.DAEMON_LSP_FORMAT_APPLY, 'destructive_or_recovery_mutation', 'Formatting reviewed file edits requires canonical Action admission.', 'code.format.apply', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.DAEMON_LSP_IMPORTS_ORGANIZE_APPLY, 'destructive_or_recovery_mutation', 'Organizing imports requires reviewed hashes and canonical Action admission.', 'code.imports.organize', 'use', undefined, true),
  actionSpecServerRequired(RPC_METHODS.PROJECTS_OPEN, 'auth', 'Project Open requires current requester Account and exact Machine admission before SCM/Sync realization and Account ref acceptance.', 'projects.open', 'use', undefined, true),
  ...Object.entries(PROJECT_FINITE_ACTION_RPC_METHODS_V1).map(([actionId, method]) => actionSpecServerRequired(method, 'auth',
    'Finite Project execution requires its original admitted Action and exact Machine authority before the incumbent finite operation accepts work.', actionId, 'use', undefined, true)),
  ...Object.entries(PROJECT_DEFINITION_ACTION_RPC_METHODS_V1).map(([actionId, method]) => actionSpecServerRequired(method, 'auth',
    'Project definitions retain their original admitted Action and custodian Machine access.', actionId, 'custodian_only')),
  ...Object.entries(WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS).map(([actionId, method]) => actionSpecServerRequired(method,
    'destructive_or_recovery_mutation', 'Workspace Sync controls retain the admitted requester and its Account relationship owner.',
    actionId, 'use', undefined, true)),
  ...[
  actionSpecServerRequired(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS["localServices.actions.copyUrl"], 'auth',
    'Local service control requires its admitted Action and exact Machine authority before the daemon-local service owner accepts the effect.', "localServices.actions.copyUrl", 'use'),
  actionSpecServerRequired(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS["localServices.actions.openPreview"], 'auth',
    'Local service control requires its admitted Action and exact Machine authority before the daemon-local service owner accepts the effect.', "localServices.actions.openPreview", 'use'),
  actionSpecServerRequired(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS["localServices.actions.forget"], 'auth',
    'Local service control requires its admitted Action and exact Machine authority before the daemon-local service owner accepts the effect.', "localServices.actions.forget", 'use'),
  actionSpecServerRequired(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS["localServices.actions.stopManaged"], 'auth',
    'Local service control requires its admitted Action and exact Machine authority before the daemon-local service owner accepts the effect.', "localServices.actions.stopManaged", 'use'),
  actionSpecServerRequired(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS["localServices.actions.restartManaged"], 'auth',
    'Local service control requires its admitted Action and exact Machine authority before the daemon-local service owner accepts the effect.', "localServices.actions.restartManaged", 'use', undefined, true),
  actionSpecServerRequired(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS["localServices.actions.terminateDetected"], 'auth',
    'Local service control requires its admitted Action and exact Machine authority before the daemon-local service owner accepts the effect.', "localServices.actions.terminateDetected", 'use')
],
  actionSpecServerRequired(RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN, 'auth', 'Source-host materialization is the same admitted Project Open effect under the incumbent Sync controller custody; target acceptance remains at Open.', 'projects.open', 'custodian_only', undefined, true) satisfies MachineRpcRoutePolicyV1,
  serverRequired(RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS, 'auth', 'Machine access-loss cleanup is a server-origin notification to the current custodian installation; the body subject is never caller authority and this method has no direct or peer route.', 'custodian_only'),
  serverRequired(RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_ADMISSION, 'auth', 'The Home reads or retires disclosure for one selected service through the current custodian installation and Machine admission; this method has no client or direct route.', 'use'),
  serverRequired(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, 'auth', 'Exact-daemon replay can consume input-sensitive human consent, so it requires verified caller authority from authenticated server ingress; an approved Artifact alone is not decision authority.', 'use'),
  serverRequired(
    RPC_METHODS.DAEMON_SESSION_FOLLOW_SOURCE_KEY_PREPARE,
    'sharing',
    'Follow source-key preparation carries private source material only after the server revalidates the current edge, caller, destination audience, and exact ephemeral Machine binding.',
    'use', SERVER_REQUIRED_SCOPE,
    'followSourceKeyPreparation',
  ),
  actionSpecServerRequired(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESUME_V3, 'destructive_or_recovery_mutation', 'Interrupted handoff Resume records explicit revision-bound recovery intent and stays server-routed.', 'session.handoff.prepare_target.resume', 'custodian_only'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_RESUME_V2, 'destructive_or_recovery_mutation', 'Predecessor V2 target Resume can start a session runtime and stays server-routed.', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE, 'destructive_or_recovery_mutation', 'External-session link creation mutates durable session linkage and stays server-routed.', 'sessions.external.link.ensure', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_ATTACH, 'destructive_or_recovery_mutation', 'External-session follow mutates follow leases and stays server-routed.', 'sessions.external.follow', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_DETACH, 'destructive_or_recovery_mutation', 'External-session unfollow mutates follow leases and stays server-routed.', 'sessions.external.unfollow', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_BACKGROUND_FOLLOW_SET, 'destructive_or_recovery_mutation', 'External-session background-follow changes stay server-routed.', 'sessions.external.backgroundFollow.set', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER, 'destructive_or_recovery_mutation', 'External-session takeover moves ownership into Happier runtime and stays server-routed.', 'sessions.external.takeover', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_MATERIALIZE_START, 'destructive_or_recovery_mutation', 'External-session materialization starts a durable operation and stays server-routed.', 'sessions.external.materialize.start', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TAKEOVER_START, 'destructive_or_recovery_mutation', 'External-session takeover start selects a durable operation claim and stays server-routed.', 'sessions.external.takeover.start', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_STATUS_GET, 'server_persistence', 'External-session operation status passively reads durable operation state and stays server-routed.', 'sessions.external.operation.status.get', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_CANCEL, 'destructive_or_recovery_mutation', 'External-session operation cancellation records explicit durable intent and stays server-routed.', 'sessions.external.operation.cancel', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RESUME, 'destructive_or_recovery_mutation', 'External-session operation Resume records explicit durable recovery intent and stays server-routed.', 'sessions.external.operation.resume', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_RETRY, 'destructive_or_recovery_mutation', 'External-session operation Retry records explicit durable recovery intent and stays server-routed.', 'sessions.external.operation.retry', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_OPERATION_DISCARD, 'destructive_or_recovery_mutation', 'External-session operation discard is destructive and stays server-routed.', 'sessions.external.operation.discard', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST, 'ambiguous', 'External-session candidate discovery can expose local provider metadata and stays server-routed.', 'sessions.external.candidates.list', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_CANDIDATE_DELETE, 'destructive_or_recovery_mutation', 'Deleting an Agent-owned session candidate is irreversible at the Agent and stays server-routed.', 'sessions.external.candidate.delete', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_STATUS_GET, 'ambiguous', 'External-session status reads process/provider state and stay server-routed.', 'sessions.external.status.get', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE, 'reconnect_catch_up', 'External-session transcript page reads participate in reconnect/catch-up semantics and stay server-routed.', 'sessions.external.transcript.page', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER, 'reconnect_catch_up', 'External-session transcript read-after reads participate in reconnect/catch-up semantics and stay server-routed.', 'sessions.external.transcript.readAfter', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST_LEGACY, 'ambiguous', 'Legacy direct-session alias for external-session candidate discovery stays server-routed.', 'sessions.external.candidates.list', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_CANDIDATE_DELETE_LEGACY, 'destructive_or_recovery_mutation', 'Legacy direct-session alias for external-session candidate deletion is the same irreversible Agent-side deletion and stays server-routed.', 'sessions.external.candidate.delete', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE_LEGACY, 'destructive_or_recovery_mutation', 'Legacy direct-session alias for external-session link creation stays server-routed.', 'sessions.external.link.ensure', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_ATTACH_LEGACY, 'destructive_or_recovery_mutation', 'Legacy direct-session alias for external-session follow stays server-routed.', 'sessions.external.follow', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_DETACH_LEGACY, 'destructive_or_recovery_mutation', 'Legacy direct-session alias for external-session unfollow stays server-routed.', 'sessions.external.unfollow', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_FOLLOW_POLICY_SET_LEGACY, 'destructive_or_recovery_mutation', 'Legacy direct-session alias for external-session follow policy stays server-routed.', 'sessions.external.backgroundFollow.set', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET_LEGACY, 'ambiguous', 'Legacy direct-session alias for external-session status stays server-routed.', 'sessions.external.status.get', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_PAGE_LEGACY, 'reconnect_catch_up', 'Legacy direct-session alias for external-session transcript page stays server-routed.', 'sessions.external.transcript.page', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER_LEGACY, 'reconnect_catch_up', 'Legacy direct-session alias for external-session transcript read-after stays server-routed.', 'sessions.external.transcript.readAfter', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_LEGACY, 'destructive_or_recovery_mutation', 'Legacy direct-session alias for external-session takeover stays server-routed.', 'sessions.external.takeover', 'custodian_only'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_DIRECT_SESSION_TAKEOVER_PERSIST_LEGACY, 'destructive_or_recovery_mutation', 'Legacy direct-session takeoverPersist alias stays server-routed through external-session takeover.', 'sessions.external.takeover', 'custodian_only'),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_TERMINAL_COMPOSER_CLEAR, 'destructive_or_recovery_mutation', 'Terminal composer clear mutates a live session runtime draft and stays server-routed.', 'session.terminalComposer.clear', 'use', SERVER_REQUIRED_SCOPE),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_PENDING_INPUT_INTERRUPT_AND_RUN, 'destructive_or_recovery_mutation', 'Interrupt-and-run stops a live provider turn and promotes an exact queued prompt, so it stays on the authenticated server-scoped session route.', 'session.pendingInput.interruptAndRun', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1, 'durable_session_write', 'Exact-turn cancellation mutates the live Session runtime and remains bound to server-authoritative Session access.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_GUARD_NOTICE, 'durable_session_write', 'Guard notices commit Session metadata and transcript receipts through the current owner on the authenticated exact-Session route.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1, 'auth', 'A person\'s saved choices reach their running Session only through the authenticated exact-Session route of its owner.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_AGENT_TOOL_CALL_V1, 'auth', 'Native Agent tool calls execute inside the live Session authority boundary and stay on the authenticated Session route.', 'use', SERVER_REQUIRED_SCOPE),
  ...serverRequiredRows([
    SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_OPEN,
    SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_READ,
    SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_INPUT,
    SESSION_RPC_METHODS.SESSION_AGENT_TERMINAL_DETACH,
  ], 'auth', 'Held Agent terminal attachment stays on the authenticated Session-owner route without shared Machine or Runner access.',
  'custodian_only', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1, 'auth',
      'Applied native child selection is private to the exact active Session owner and stays on the authenticated Session route.', 'custodian_only', SERVER_REQUIRED_SCOPE) satisfies MachineRpcRoutePolicyV1,
  serverRequired(SESSION_RPC_METHODS.SESSION_WORKING_DIRECTORY_GET_V1, 'auth',
      'A running Session’s directory is private to its owner and stays on the authenticated Session route.', 'custodian_only', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_AGENT_CONTROL_CATALOG_READ_V1, 'auth',
      'Live Agent control catalogs stay on the authenticated Session owner route.', 'custodian_only', SERVER_REQUIRED_SCOPE),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_MESSAGE_REPLY, 'durable_session_write', 'Explicit replies publish through the exact admitted receiving Session and its current publisher.', 'session.message.reply', 'custodian_only', SERVER_REQUIRED_SCOPE) satisfies MachineRpcRoutePolicyV1,
  serverRequired(SESSION_RPC_METHODS.DISCUSSION_AGENT_POST_V1, 'auth', 'Discussion Agent posts retain the current authenticated Session publisher and original Discussion custody.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_MESSAGE_REPLY_OBSERVE_V1, 'auth', 'Reply observation changes only the original request through the authenticated source Session publisher.', 'use', SERVER_REQUIRED_SCOPE),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_NEEDS_YOU_RAISE, 'durable_session_write', 'Questions are raised by the admitted Session through its canonical request owner.', 'session.needs_you.raise', 'use', SERVER_REQUIRED_SCOPE),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_PLAN_OFFER, 'durable_session_write', 'The admitted Session publishes its plan through the current Session publisher.', SESSION_PLAN_OFFER_ACTION_ID_V1, 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_PLAN_OFFER_RESPOND_V1, 'durable_session_write', 'The present person answers the offer through its current Session publisher.', 'use', SERVER_REQUIRED_SCOPE),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_STRUCTURED_QUESTION_RESPOND_V1, 'durable_session_write', 'Structured question responses retain the authenticated responder and canonical question decision owner.', 'session.user_action.answer', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_PLUGIN_CATALOG_INVALIDATE_V1, 'auth', 'Daemon catalog invalidation is an exact Session-owner freshness signal; it grants no executable admission and stays on the authenticated Session route.', 'custodian_only', SERVER_REQUIRED_SCOPE) satisfies MachineRpcRoutePolicyV1,
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_MANAGED_HOOKS, 'durable_session_write', 'Managed hooks are read and toggled by the live Session runtime for its own Session owner.', MANAGED_SESSION_HOOKS_ACTION_ID_V1, 'use', SERVER_REQUIRED_SCOPE),
  actionSpecServerRequired(SESSION_RPC_METHODS.SESSION_NATIVE_SUBAGENT_CONTROL, 'durable_session_write', 'Native child control steers or stops a child of the exact live Session.', SESSION_SUBAGENTS_CONTROL_ACTION_ID, 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1, 'auth', 'MCP App resources are read by the live Session under its server-admitted reader.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_MCP_APP_TOOL_CALL_V1, 'auth', 'MCP App tool calls run in the live Session under its server-admitted submitter.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(SESSION_RPC_METHODS.SESSION_PROVIDER_CLI_ATTACH_PREPARE, 'auth', 'Native CLI attachment prepares live terminal custody under exact Session-owner authority and stays on the authenticated Session route.', 'use', SERVER_REQUIRED_SCOPE),
  ...serverRequiredRows(PLUGIN_PERMISSION_GRANT_METHODS, 'auth', 'Plugin permission grant reads and mutations are authorization policy state and stay server-routed.', 'use'),
  ...serverRequiredRows(REVIEW_COMMENT_METHODS, 'server_persistence', 'Review comment reads and mutations operate on durable review-comment state and stay server-routed.', 'use'),
  ...serverRequiredRows(SESSION_AUTH_CONTROL_METHODS, 'auth', 'Session connected-service auth runtime controls expose or mutate authentication state and stay server-routed.', 'use', SERVER_REQUIRED_SCOPE),
  ...serverRequiredRows(
    [
      SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_OPEN_V1,
      SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_NEXT_V1,
      SESSION_RPC_METHODS.SESSION_MANAGED_SERVICE_ENDPOINT_READ_CANCEL_V1,
    ],
    'auth',
    'Managed-service endpoint open, bounded body reads, and cancellation remain private exact-handle transports on the authenticated Session route.',
    'use', SERVER_REQUIRED_SCOPE,
  ),
  serverRequired(SESSION_RPC_METHODS.SESSION_MANAGED_SERVICES_CUSTODY_V1, 'auth',
    'Managed-service custody stays on the authenticated Session-owner transport without granting direct or Runner Machine authority.', 'custodian_only', SERVER_REQUIRED_SCOPE),
  ...serverRequiredRows([
  RPC_METHODS.DAEMON_VOICE_CLIENT_RAW_CREDENTIAL_MATERIALIZE,
  RPC_METHODS.DAEMON_VOICE_CLIENT_ACCOUNT_OPERATION,
  RPC_METHODS.DAEMON_VOICE_CLIENT_RAW_CREDENTIAL_AUTHORIZATION_INSPECT,
  RPC_METHODS.DAEMON_VOICE_CLIENT_RAW_CREDENTIAL_AUTHORIZATION_REQUEST,
], 'auth', 'Voice client credential materialization and authorization expose or mutate credential access state and stay on the authenticated server route.', 'custodian_only'),
  ...serverRequiredRows(SESSION_USAGE_LIMIT_RECOVERY_CREDIT_METHODS, 'billing', 'Applying a native usage-limit reset credit spends the Machine custodian’s provider credit.', 'custodian_only', SERVER_REQUIRED_SCOPE),
  ...serverRequiredRows(
    [
      SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1,
      SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1,
    ],
    'pending_queue',
    'Verdict-free Pending wake capability discovery and publication stay on the authenticated exact-session route; they neither decide eligibility nor create a machine-direct authority path.',
    'use', SERVER_REQUIRED_SCOPE,
  ),
  serverRequired(
    SESSION_RPC_METHODS.EXECUTION_RUN_BROKER_AUTHORITY_RESOLVE_V1,
    'auth',
    'Live Execution Run broker-authority resolution is an owner-only currentness decision and stays on the authenticated exact-Session route.',
    'use', SERVER_REQUIRED_SCOPE,
  ),
  serverRequired(RPC_METHODS.SESSION_AGENT_TRANSITION, 'durable_session_write', 'Same-Session Agent transition stops the exact source runtime, commits a sealed current view, appends a transcript divider, and re-admits one input; it depends on server-authoritative session write access and stays server-routed.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.SESSION_CONTINUATION_INSPECT, 'ambiguous', 'Live continuation eligibility reads decrypted owner Session metadata and grants no authority; it stays on the authenticated server route because its answer depends on server-authoritative session access.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.SESSION_CONTINUATION_INSPECT_BATCH, 'ambiguous', 'The ordered Agent-picker continuation projection shares one decrypted owner Session read across its targets; it grants no authority and stays on the authenticated server route for the same reason as the single-target compatibility operation.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.SESSION_CONTINUATION_INSPECT_BACKEND_TARGETS, 'ambiguous', 'Released clients use this compatibility route for configured targets, with the same Session read authority as the ordinary batch.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.SESSION_AGENT_TRANSITION_BRIEF_PREVIEW, 'ambiguous', 'Rebuilding the handoff a transcript divider stands for reads decrypted owner Session metadata and transcript rows and grants no authority; it is classified with the continuation READ it mirrors, not with the transition mutation it describes, and stays server-routed because its answer depends on server-authoritative session access.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART, 'durable_session_write', 'Per-session runner restart depends on server-authoritative session write access and stays server-routed.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_CONFIRMED_BACKGROUND, 'durable_session_write', 'Confirmed background-work Session runner restart depends on server-authoritative session write access and stays server-routed.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_V2, 'durable_session_write', 'Process-attested Provider recovery restart depends on server-authoritative session write access and stays server-routed.', 'use', SERVER_REQUIRED_SCOPE),
  ...[
  serverRequired(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use', undefined, undefined, true),
  serverRequired(RPC_METHODS.SPAWN_HAPPY_SESSION, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.SESSION_SPAWN_NEW, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.DAEMON_WORKFLOW_REQUESTER_CUSTODY, 'auth',
    'Workflow requester custody uses current Machine Use and an installation-sealed requester sign-in. It never launches a process.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_WORKFLOW_PROJECT_FILES_COPY, 'auth',
    'Copying Project files requires Home admission for the scheduled Run and its exact source installation.', 'custodian_only'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.DAEMON_SPAWN_SESSION_ABANDON, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.DAEMON_SESSION_CREATION_INTENT, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.SESSION_CONTINUE_WITH_REPLAY, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.SESSION_FORK, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.SESSION_FORK_PROVIDER_SAFE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.SESSION_PERMISSION_RESPOND, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.SESSION_USER_ACTION_ANSWER, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.SESSION_PERMISSION_MODE_SET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH, 'durable_session_write',
    'Switch bindings under the current Session owner’s authorization.', SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS, 'auth',
    'Read routing choices under the current Session owner’s authorization.', ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_CHOICES, 'auth',
    'Read the Session owner’s effective configuration choices.', ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_SET, 'durable_session_write',
    'Write configuration intent under the current Session owner’s authorization.', SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, 'use'),
  actionSpecServerRequired(RPC_METHODS.DAEMON_SESSION_START_TOOL_SERVERS_READ, 'auth',
    'Name the tool servers the Session owner’s own start brought.', 'session.capabilities.get', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_GOAL_GET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_GOAL_SET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_GOAL_SET_IF_CURRENT, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_GOAL_SET_V2, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_GOAL_SET_CONDITIONS, 'durable_session_write',
    'Update Session Goal conditions under the current Session owner’s authorization.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_GOAL_CLEAR, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.DAEMON_SESSION_INPUT_USAGE_LIMIT_RECOVERY_V1, 'durable_session_write',
    'The Session owner reads and cancels exact account recovery waits through its own Machine.', 'custodian_only', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.APPROVAL_REQUEST_LIST, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.APPROVAL_REQUEST_GET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.APPROVAL_REQUEST_CREATE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.APPROVAL_REQUEST_DECIDE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(RPC_METHODS.SESSIONS_SUBAGENTS_LIST, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.SESSIONS_SUBAGENTS_GET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.SESSIONS_SUBAGENTS_WATCH, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.SESSIONS_SUBAGENTS_UPSERT, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.SESSIONS_SUBAGENTS_UPDATE_STATUS, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(RPC_METHODS.SESSIONS_SUBAGENTS_COMPLETE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_CONNECTED_SERVICE_AUTH_INVALIDATE_TRANSPORTS, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_MATERIALIZE_NEXT, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_GOAL_GET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_GOAL_SET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_GOAL_CLEAR, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_REVIEW_START_INLINE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_WORK_STATE_GET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_CLOUD_TRANSCRIPT_OBSERVE_V1, 'durable_session_write',
    'Only the admitted Session owner may request Cloud history and durable transcript publication.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_CHECKPOINT_CODE_ROLLBACK, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLE_SET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  actionSpecServerRequired(CREW_UPDATE_ACTION_ID_V1, 'durable_session_write',
    'Session-backed Crew updates use the addressed owner and its edit journal.', CREW_UPDATE_ACTION_ID_V1, 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLES_CONFIGURATION_SET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLES_OVERRIDE_SET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLES_OVERRIDE_CLEAR, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLES_ADD, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLES_REMOVE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_NOTES_SET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLES_APPLY_TO_REPORTS, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_WORKFLOW_STEP_WITHDRAW, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.SESSION_USER_MESSAGE_SEND, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_START, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_SEND, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_USER_TRANSCRIPT_COMMIT_V1, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  ...serverRequiredRows([SESSION_RPC_METHODS.SIDE_QUESTION_START_V1, SESSION_RPC_METHODS.SIDE_QUESTION_STOP_V1, SESSION_RPC_METHODS.SIDE_QUESTION_PROMOTE_V1],
    'durable_session_write', 'Home relays the signed Side Question effect to the current Session publisher.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.SESSION_DELETE, 'destructive_or_recovery_mutation',
    'Detached conversation history deletion uses exact Machine admission and the retained Run requester owner.', 'use'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_GET, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use'),
  serverRequired(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'custodian_only'),
  serverRequired(SESSION_RPC_METHODS.SESSION_ROLLBACK, 'durable_session_write',
    'Session and execution-run lifecycle/state methods remain server-required; detached Runs use exact Machine admission while attached Runs retain Session authority.', 'use')
],
  serverRequired(RPC_METHODS.STOP_SESSION, 'durable_session_write', 'Session stop is a durable session lifecycle write; a restricted Runner reaches it with the stop authority its own Session principal carries.', 'use', SERVER_REQUIRED_SCOPE, 'stopSession'),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CAPABILITY_GET_V1,
    RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_RELEASE
  ], 'server_persistence', 'Transfer control-plane RPC remains server-required; PMS bounded-transfer flows own direct byte movement and durable token/control reconciliation.', 'use', undefined, undefined, true),
  ...serverRequiredRows(RPC_INTERNAL_METHOD_FAMILIES.promptTransfer, 'server_persistence', 'Transfer control-plane RPC remains server-required; PMS bounded-transfer flows own direct byte movement and durable token/control reconciliation.', 'use'),
  ...serverRequiredRows(TRANSFER_CONTROL_INBOUND_METHODS, 'server_persistence', 'Transfer control-plane RPC remains server-required; PMS bounded-transfer flows own direct byte movement and durable token/control reconciliation.', 'use', undefined, 'submitAgentInput', true),
  ...serverRequiredRows(TRANSFER_CONTROL_OUTBOUND_METHODS, 'server_persistence', 'Transfer control-plane RPC remains server-required; PMS bounded-transfer flows own direct byte movement and durable token/control reconciliation.', 'use', undefined, 'readTranscript', true),
  // Normal controls enter the requester's accepted Workspace and Account owner.
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE,
  ], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', 'use', undefined, undefined, true),
  // These separate target transports retain their existing private custody.
  // `custodian_only` governs a direct call by this method. Admitted finite
  // preparation instead reaches PREPARE_BETWEEN at Use: Home admits it through
  // operationRpcMethod (server externalActionExecutionAuthorization), and the
  // seal site refuses a controller another person holds.
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_HANDOFF_SOURCE_PHASE,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_STAGE,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_APPLY,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_STAGE_DISCARD,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_CAPTURE_RELEASE
  ], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', 'custodian_only', undefined, undefined, true),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE
  ], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', 'custodian_only'),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_REMOVE
  ], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', 'custodian_only', undefined, undefined, true),
  serverRequired(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT,
    'destructive_or_recovery_mutation', 'Destination replacement preflight uses the selected Machine Manage admission; native target custody still owns the destination root.', 'manage') satisfies MachineRpcRoutePolicyV1,
  serverRequired(RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_CONFLICT_RECOVER, 'destructive_or_recovery_mutation',
    'Daemon-local or repository mutation remains server-routed.', 'use', undefined, undefined, true),
  ...[...serverRequiredRows([RPC_METHODS.DAEMON_LSP_RESTART], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "use", undefined, undefined, true),
  ...serverRequiredRows([RPC_METHODS.STOP_DAEMON], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "manage"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "use"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET, RPC_METHODS.DAEMON_MEMORY_CLEAR_INDEX], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "manage"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_VOICE_SPEECH_SETTINGS_ACTION_EXECUTE], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "use"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_INFERENCE_MODELS_INSTALL, RPC_METHODS.DAEMON_INFERENCE_MODELS_LICENSE_ACCEPT, RPC_METHODS.DAEMON_INFERENCE_MODELS_REMOVE], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "manage"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_INFERENCE_MODELS_WARM, RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_ACK, RPC_METHODS.DAEMON_VOICE_INFERENCE_TTS_STREAM_CANCEL, RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_UPLOAD_ABORT, RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_CANCEL, RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CANCEL, RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_ABORT, RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_ABORT], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "use"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE, RPC_METHODS.DAEMON_PROVIDERS_MODEL_SETTINGS_MUTATE, RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFIRM, RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_CONFLICT_CONFIRM], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "custodian_only"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_EXTENSIONS_RELOAD, RPC_METHODS.SKILLS_MACHINE_INSTALL, RPC_METHODS.SKILLS_MACHINE_UNINSTALL], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "manage"),
  ...serverRequiredRows([RPC_METHODS.SCM_CHANGE_INCLUDE, RPC_METHODS.SCM_CHANGE_EXCLUDE, RPC_METHODS.SCM_CHANGE_DISCARD, RPC_METHODS.SCM_COMMIT_CREATE, RPC_METHODS.SCM_COMMIT_CREATE_FOR_FILES, RPC_METHODS.SCM_COMMIT_BACKOUT, RPC_METHODS.SCM_COMMIT_UNDO_LAST, RPC_METHODS.SCM_BRANCH_CREATE, RPC_METHODS.SCM_BRANCH_CHECKOUT, RPC_METHODS.SCM_BRANCH_MERGE, RPC_METHODS.SCM_BRANCH_REBASE, RPC_METHODS.SCM_BRANCH_OPERATION_CONTINUE, RPC_METHODS.SCM_BRANCH_OPERATION_SKIP, RPC_METHODS.SCM_BRANCH_OPERATION_ABORT, RPC_METHODS.SCM_CONFLICT_ACCEPT_SIDE, RPC_METHODS.SCM_CONFLICT_MARK_RESOLVED, RPC_METHODS.SCM_WORKTREE_CREATE, RPC_METHODS.SCM_WORKTREE_REMOVE, RPC_METHODS.SCM_WORKTREE_PRUNE, RPC_METHODS.SCM_REMOTE_ADD, RPC_METHODS.SCM_REMOTE_SET_URL, RPC_METHODS.SCM_REMOTE_REMOVE, RPC_METHODS.SCM_REMOTE_FETCH, RPC_METHODS.SCM_REMOTE_PUSH, RPC_METHODS.SCM_REMOTE_PULL, RPC_METHODS.SCM_REMOTE_PUBLISH, RPC_METHODS.SCM_STASH_DROP, RPC_METHODS.SCM_STASH_CREATE, RPC_METHODS.SCM_STASH_POP, RPC_METHODS.SCM_STASH_APPLY, RPC_METHODS.SCM_PULL_REQUEST_CHECKOUT, RPC_METHODS.SCM_PULL_REQUEST_PREPARE_WORKTREE, RPC_METHODS.SCM_PULL_REQUEST_RUN_STACKED, RPC_METHODS.SCM_REPOSITORY_CLONE, RPC_METHODS.SCM_REPOSITORY_INIT, RPC_METHODS.SCM_REPOSITORY_REMOVE_INDEX_LOCK, RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE, RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_EDIT, RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_UNDO, SCM_SUGGESTION_APPLY_METHOD], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "use", undefined, undefined, true),
  ...serverRequiredRows([RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_DELETE, RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_CLEAR], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "custodian_only", undefined, undefined, true),
  ...serverRequiredRows([RPC_METHODS.SCM_DIFF_SUMMARY_REFINE, RPC_METHODS.SCM_DIFF_SUMMARY_ADD_OUTPUTS, RPC_METHODS.SCM_DIFF_SUMMARY_DISCUSS], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "use", undefined, undefined, true),
  ...serverRequiredRows([RPC_METHODS.SCM_DIFF_SUMMARY_REVIEWED_MARK, RPC_METHODS.SCM_DIFF_SUMMARY_REVIEWED_UNMARK], 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', "custodian_only", undefined, undefined, true)],
  ...serverRequiredRows(LOCAL_MUTATION_AGENT_INPUT_METHODS, 'destructive_or_recovery_mutation', 'Daemon-local or repository mutation remains server-routed.', 'use', undefined, 'submitAgentInput', true),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_GET, RPC_METHODS.DAEMON_WORKSPACE_SYNC_LIST,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_WATCH, RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_FILE_READ, RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATION_OBSERVE, RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT,
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', 'use', undefined, undefined, true),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_SELECTION_DIAGNOSE,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_FILE_READ,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_ENTRY_OBSERVE,
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_SELECTION_DIAGNOSE
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', 'custodian_only', undefined, undefined, true),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', 'custodian_only'),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_WORKSPACE_SYNC_LEGACY_INSPECT
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', 'manage'),
  ...[...serverRequiredRows([RPC_METHODS.DAEMON_MEMORY_SEARCH, RPC_METHODS.DAEMON_MEMORY_GET_WINDOW, RPC_METHODS.DAEMON_MEMORY_ENSURE_UP_TO_DATE, RPC_METHODS.DAEMON_PROVIDERS_BATCH, RPC_METHODS.DAEMON_PROVIDERS_PROBE, RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH, RPC_METHODS.DAEMON_PROVIDERS_MODELS, RPC_METHODS.DAEMON_PROVIDERS_MODEL_LOAD, RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "custodian_only"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "use"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_REQUEST_POLICY_SUPPORT, RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_RESOURCE_TEST_CANDIDATE, RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS, RPC_METHODS.DAEMON_PROVIDERS_PROFILE_MIGRATION_PREVIEW], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "custodian_only"),
  ...serverRequiredRows([RPC_METHODS.SKILLS_FOUND_LIST, RPC_METHODS.DAEMON_SERVER_WORK_STATUS, RPC_METHODS.DAEMON_SESSION_VENDOR_PLUGIN_CATALOG_LIST, RPC_METHODS.DAEMON_SESSION_SKILL_CATALOG_LIST], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "use"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE, RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "custodian_only", undefined, undefined, true),
  ...serverRequiredRows([RPC_METHODS.PREVIEW_ENV, RPC_METHODS.DAEMON_WORKSPACE_FILES_LIST, RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH, RPC_METHODS.DAEMON_LSP_SYNC, RPC_METHODS.DAEMON_LSP_QUERY, RPC_METHODS.DAEMON_LSP_WATCH, RPC_METHODS.DAEMON_WORKSPACE_FILES_REPLACE_PREVIEW], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "use", undefined, undefined, true),
  ...serverRequiredRows([RPC_METHODS.DAEMON_PROJECT_WORKER_DEPENDENCIES], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "custodian_only"),
  ...serverRequiredRows([
    RPC_METHODS.DIFFTASTIC,
    RPC_METHODS.DAEMON_SESSION_LOG_TAIL,
    RPC_METHODS.SESSION_LOG_TAIL
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "use", undefined, undefined, true),
  ...serverRequiredRows([
    RPC_METHODS.TRANSCRIPT_PAGE,
    RPC_METHODS.TRANSCRIPT_READ_AFTER,
    RPC_METHODS.TRANSCRIPT_FOLLOW,
    RPC_METHODS.TRANSCRIPT_UNFOLLOW,
    RPC_METHODS.TRANSCRIPT_SEARCH
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "use"),
  ...serverRequiredRows([
    RPC_METHODS.SCM_STATUS_SNAPSHOT,
    RPC_METHODS.SCM_REPOSITORY_DISCOVER,
    RPC_METHODS.SCM_COMMIT_RESOLVE_OUTCOME,
    RPC_METHODS.SCM_DIFF_FILE,
    RPC_METHODS.SCM_BLAME_FILE,
    RPC_METHODS.SCM_FILE_READ,
    RPC_METHODS.SCM_DIFF_COMMIT,
    RPC_METHODS.SCM_LOG_LIST,
    RPC_METHODS.SCM_HISTORY_ENTRIES,
    RPC_METHODS.SCM_BRANCH_LIST,
    RPC_METHODS.SCM_WORK_EVIDENCE_READ,
    RPC_METHODS.SCM_STASH_LIST,
    RPC_METHODS.SCM_STASH_SHOW,
    RPC_METHODS.SCM_WORKTREES_ENRICHMENT,
    RPC_METHODS.SCM_PULL_REQUEST_LIST,
    RPC_METHODS.SCM_PULL_REQUEST_GET,
    RPC_METHODS.SCM_PULL_REQUEST_OPEN_COMPOSE,
    RPC_METHODS.SCM_HOSTING_REPOSITORY_RESOLVE_ADDRESS,
    RPC_METHODS.SCM_HOSTING_REPOSITORY_GET,
    RPC_METHODS.SCM_HOSTING_REPOSITORY_DESCRIBE_PUBLISH_TARGETS,
    RPC_METHODS.SCM_DIFF_SUMMARY_GENERATE,
    RPC_METHODS.SCM_DIFF_SUMMARY_DRAFT_PULL_REQUEST,
    RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_READ,
    RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST,
    RPC_METHODS.CAPABILITIES_DETECT,
    RPC_METHODS.BUGREPORT_COLLECT_DIAGNOSTICS,
    RPC_METHODS.BUGREPORT_GET_LOG_TAIL,
    RPC_METHODS.WORKSPACE_ANCHORS_RESOLVE,
    RPC_METHODS.WORKSPACE_FAVICON_RESOLVE
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "use", undefined, undefined, true),
  ...serverRequiredRows([
    SESSION_RPC_METHODS.SESSION_VENDOR_PLUGIN_CATALOG_LIST,
    SESSION_RPC_METHODS.SESSION_SKILL_CATALOG_LIST
  ], 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', "use")],
  ...serverRequiredRows(AMBIGUOUS_READ_RUNNER_READABLE_METHODS, 'ambiguous', 'Read or external-service behavior has privacy, access-policy, transcript, or side-effect ambiguity and must stay on the server route until proven safe.', 'use', undefined, 'readTranscript', true),
  ...[...serverRequiredRows([RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET, RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3], 'server_persistence', 'Server persistence or external provider state remains server-authoritative for this RPC family.', "use"),
  ...serverRequiredRows([RPC_METHODS.DAEMON_SESSION_HANDOFF_START, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET, RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT, RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT, RPC_METHODS.DAEMON_SESSION_HANDOFF_STATUS_GET, RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_STATUS_GET_V3, RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_TARGET_CONFIRM_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V2, RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V2], 'server_persistence', 'Server persistence or external provider state remains server-authoritative for this RPC family.', "custodian_only"),
  ...serverRequiredRows([
    RPC_METHODS.SCM_PULL_REQUEST_OPEN_OR_REUSE,
    RPC_METHODS.SCM_PULL_REQUEST_OPEN_FOR_FILES,
    RPC_METHODS.SCM_HOSTING_REPOSITORY_PUBLISH
  ], 'server_persistence', 'Server persistence or external provider state remains server-authoritative for this RPC family.', "use", undefined, undefined, true),
  ...serverRequiredRows([
    RPC_METHODS.BUGREPORT_UPLOAD_ARTIFACT,
    RPC_METHODS.TRANSCRIPT_IMPORT
  ], 'server_persistence', 'Server persistence or external provider state remains server-authoritative for this RPC family.', "use"),
  ...serverRequiredRows([
    RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CLAIM
  ], 'server_persistence', 'Server persistence or external provider state remains server-authoritative for this RPC family.', "use", undefined, undefined, true)],
  ...serverRequiredRows(AUTOMATION_METHODS, 'automation', 'Automation and invocation surfaces stay server-required until separate policy and command-receipt semantics are accepted.', 'use', undefined, undefined, true),
  ...serverRequiredRows(ACCOUNT_QUOTA_RECOVERY_METHODS, 'billing', 'Connected-service quota recovery credit consumption mutates account quota/recovery state and stays server-routed.', 'custodian_only'),
  serverRequired(RPC_METHODS.KILL_SESSION, 'durable_session_write', 'Session kill is a durable/destructive lifecycle mutation and must stay server-routed.', 'use', SERVER_REQUIRED_SCOPE),
  serverRequired(RPC_METHODS.BASH, 'ambiguous', 'Shell execution has broad side-effect and access-policy ambiguity and must stay server-routed.', 'manage', undefined, undefined, true),
  EXTERNAL_ACTION_DAEMON_DISPATCH_ROUTE_POLICY,
  { method: RPC_METHODS.DAEMON_PLUGIN_UI_HOST_RESOURCE_FOLLOW, routeClass: 'server_required',
    rationale: 'Host Resource observation retains the signed original Account Action for the lifetime of its socket continuation.',
    ownerPacket: 'PMS-5', rpcClassification: 'internal_only', sharedMachineAccess: 'use',
    scope: SERVER_REQUIRED_SCOPE, serverRequiredReason: 'auth' },
] satisfies readonly MachineRpcRoutePolicyV1[]);

// cli-v0.2.17 registered this retired raw Session method. Retain its refusal
// and requester isolation without restoring registration or shared access.
const RETAINED_RIPGREP_REFUSAL_POLICY: MachineRpcRoutePolicyV1 = {
  method: 'ripgrep',
  routeClass: 'server_required',
  rationale: 'No deployed PMS-5 route policy row exists for this method; deny direct by default.',
  ownerPacket: 'PMS-5',
  rpcClassification: 'advisory_unclassified',
  sharedMachineAccess: 'custodian_only',
  scope: SERVER_REQUIRED_SCOPE,
  serverRequiredReason: 'unclassified',
  requesterExecutionIsolationRequired: true,
};

const POLICY_BY_METHOD = new Map<string, MachineRpcRoutePolicyV1>();
for (const policy of [RETAINED_RIPGREP_REFUSAL_POLICY, ...MACHINE_RPC_ROUTE_POLICIES]) {
  if (!POLICY_BY_METHOD.has(policy.method)) {
    POLICY_BY_METHOD.set(policy.method, policy);
  }
}

function createPolicyMap(
  policies: readonly MachineRpcRoutePolicyV1[],
): Map<string, MachineRpcRoutePolicyV1> {
  const policyMap = new Map<string, MachineRpcRoutePolicyV1>();
  for (const policy of policies) {
    if (!policyMap.has(policy.method)) {
      policyMap.set(policy.method, policy);
    }
  }
  return policyMap;
}

function collectRegisteredMachineRpcMethods(): readonly string[] {
  return Object.freeze([
    ...LOCAL_HISTORY_READ_ACTION_IDS,
    ...LOCAL_HISTORY_WRITE_ACTION_IDS,
    ...SESSION_WORKSPACE_RETURN_ACTION_IDS_V1,
    ...Object.values(PROJECT_DEFINITION_ACTION_RPC_METHODS_V1),
    ...Object.values(RPC_METHODS),
    ...Object.values(SESSION_RPC_METHODS),
    EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
    WORKFLOW_RUN_START_METHOD,
    SCM_SUGGESTION_APPLY_METHOD,
    ACTION_INVOKE_ACTION_ID_V1,
    CREW_UPDATE_ACTION_ID_V1,
    AGENT_SIGN_IN_STATUS_RPC_METHOD,
    AGENT_SIGN_IN_PREPARE_RPC_METHOD,
    CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD,
    CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD,
    CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
    ...Object.values(ACTION_OPERATION_RPC_METHODS_V1), ...Object.values(ACTION_OPERATION_RPC_METHODS_V2),
    ...Object.values(WORKSPACE_SYNC_RELATIONSHIP_CONTROL_ACTION_RPC_METHODS),
    MANAGED_ACTIVITY_READ_RPC_METHOD, MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD, ...MANAGED_MACHINE_ACTION_IDS_V1,
  ]);
}

export function resolveMachineRpcRoutePolicy(method: string): MachineRpcRoutePolicyV1 {
  return POLICY_BY_METHOD.get(method) ?? {
    method,
    routeClass: 'server_required',
    rationale: 'No deployed PMS-5 route policy row exists for this method; deny direct by default.',
    ownerPacket: 'PMS-5',
    rpcClassification: 'advisory_unclassified',
    sharedMachineAccess: 'custodian_only',
    scope: SERVER_REQUIRED_SCOPE,
    serverRequiredReason: 'unclassified',
  };
}

/** The qualified output Actions use terminal-byte admission before the installed owner resolves the attachment. */
export function readProjectExecutionOutputMachineAdmissionMethodV1(actionId: string) {
  return actionId === PROJECT_EXECUTION_OUTPUT_READ_ACTION_ID_V1 || actionId === PROJECT_EXECUTION_OUTPUT_COPY_ACTION_ID_V1
    ? RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES : undefined;
}

/** A verified Session Get uses the registered requester-scoped operation RPC. */
export function readSessionOperationGetRpcMethodV1(actionId: string | undefined,
  origin: ExternalActionExecutionAuthorizationV1['binding']['sessionActionOrigin']) {
  return origin && actionId === ACTION_OPERATION_GET_ACTION_ID_V1 ? ACTION_OPERATION_RPC_METHODS_V2.get : undefined;
}

/** Proof-aware effect projection; raw resume never becomes public fresh-spawn input. */
/** The inventory Action each native capability probe (a `capabilities.invoke` method) answers. */
export const NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1 = Object.freeze({
  probeModels: 'agents.models.list',
  probeModes: 'agents.session_modes.list',
  probeConfigOptions: 'agents.config_options.list',
} as const satisfies Record<string, ActionId>);

export type NativeInventoryCapabilityProbeV1 = keyof typeof NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1;

/**
 * The Action a signed root spends for one native capability invocation on its
 * own Machine. Only the root's own inventory probe resolves; Home's method-level
 * resolver above is unchanged.
 */
export function resolveCapabilityInvocationExternalActionEffectV1(invocationMethod: string,
  binding?: ExternalActionExecutionAuthorizationV1['binding']): ActionId | null {
  if (!binding || !Object.hasOwn(NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1, invocationMethod)) return null;
  const actionId = NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1[invocationMethod as NativeInventoryCapabilityProbeV1];
  return binding.actionId === actionId && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
    ? actionId : null;
}

export function resolveMachineRpcExternalActionEffectV1(method: string,
  binding?: ExternalActionExecutionAuthorizationV1['binding'],
  selectedTarget?: Readonly<{ machineId: string; installationId: string }>,
  reviewedChild?: ReviewedActionChildHttpProofV1): string | null {
  if (method === RPC_METHODS.MACHINES_VITALS_HISTORY_GET) {
    return binding?.actionId === MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (isSessionUsageLimitResetCreditRpcMethodV1(method)) {
    // Older signed grants may predate custodian-only admission. Match the retained owner identity.
    return binding?.actionId === SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.consumeResetCredit
      && binding.target.kind === 'session' && binding.accountId === binding.custodianAccountId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (method === RPC_METHODS.DAEMON_MCP_SERVERS_TEST) {
    // The installed Test handler spends this Action's retained requester admission.
    return binding?.actionId === MCP_SERVER_TEST_ACTION_ID_V1
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (method === CONNECTED_ACCOUNT_AUTHENTICATION_READ_RPC_METHOD) {
    return binding?.actionId === CONNECTED_ACCOUNT_AUTHENTICATION_ACTION_ID_BY_OPERATION.read
      && binding.sessionActionOrigin && binding.accountId === binding.custodianAccountId
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (binding?.handoffContinuation?.holdTarget) {
    // Every phase spends the same proof at its signed target installation.
    // The target's handoff owner binds the decoded input to the admitted job.
    if (selectedTarget && (selectedTarget.machineId !== binding.machineId
      || selectedTarget.installationId !== binding.installationId)) return null;
    switch (method) {
      case RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3:
      case RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_RESULT_GET_V3:
      case RPC_METHODS.SPAWN_HAPPY_SESSION:
      case RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE:
      case RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3:
      case RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3:
        return binding.actionId;
      default:
        return null;
    }
  }
  const sideQuestionActionId = readSignedSideQuestionSessionRpcActionId(resolveSocketRpcSessionAuthorization(method));
  if (sideQuestionActionId) {
    return binding?.actionId === sideQuestionActionId && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      ? sideQuestionActionId : null;
  }
  if (binding && method === readSessionOperationGetRpcMethodV1(binding.actionId, binding.sessionActionOrigin)) {
    return binding.actionId;
  }
  if (binding?.actionId === USAGE_SOURCE_DISMISS_ACTION_ID) {
    // Dismiss's eligibility read stays inside the requester’s exact Machine admission.
    return method === USAGE_SOURCE_GET_ACTION_ID && binding.accountId === binding.custodianAccountId
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (binding && isProviderActionIdV1(binding.actionId)) {
    // These foreign roots run at the requester-catalog receiver, never as a custodian RPC.
    if (binding.accountId !== binding.custodianAccountId && readRequesterProviderMachineActionRoleV1(binding.actionId)) return null;
    // Preparation uses the same admitted Provider root, on its selected installation.
    return binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? resolveProviderActionRpcEffectV1(method, binding.actionId) : null;
  }
  const signIn = binding && readMachineAgentSignInOperationV1(binding.actionId);
  if (binding && signIn) {
    const phase = method === RPC_METHODS.DAEMON_TERMINAL_CLOSE
      || signIn === 'start' && method === CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD
      || signIn !== 'start' && method === RPC_METHODS.DAEMON_TERMINAL_LIST
      || signIn !== 'cancel' && (method === AGENT_SIGN_IN_PREPARE_RPC_METHOD || method === RPC_METHODS.DAEMON_TERMINAL_ENSURE);
    return phase && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (binding.accountId === binding.custodianAccountId || resolveMachineRpcRoutePolicy(method).sharedMachineAccess !== 'custodian_only')
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (method === CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD
    && (binding?.actionId === CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1 || binding?.actionId === CONNECTED_SERVICES_ACCOUNTS_REVOKE_ACTION_ID_V1)) {
    // Both roots describe the service here. Revoke reuses this carrier after approval.
    return binding.accountId === binding.custodianAccountId
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (binding?.actionId === PET_IMPORT_ACTION_ID_V1) {
    // Preview validation is the Machine phase of the client-owned import review.
    return method === PET_DAEMON_RPC_METHODS.VALIDATE_PACKAGE
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (binding?.actionId === PROJECT_SETUP_SET_ACTION_ID_V1) return readProjectSetupSetChildRpcEffectV1(binding.actionId, method);
  const creation = readSessionActionChildCreationRpcEffectV1(method, binding, selectedTarget, reviewedChild);
  if (creation !== null) return creation;
  if (method === RPC_METHODS.CAPABILITIES_DESCRIBE && binding && isExecutionRunPreflightActionIdV1(binding.actionId)) {
    // Passive preflight spends the existing root on its exact installation;
    // it grants neither capability detection nor a different Machine effect.
    return binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  const readiness = readSessionAgentReadinessChildActionV1(binding, reviewedChild, selectedTarget);
  if (readiness) {
    if (readiness === SESSION_AGENT_READINESS_CHILDREN_V1.inventory.action) {
      return method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE || method === RPC_METHODS.CAPABILITIES_DETECT ? readiness : null;
    }
    return readiness === SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action && method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START
      || readiness === SESSION_AGENT_READINESS_CHILDREN_V1.status.action && method === RPC_METHODS.DAEMON_AGENTS_INSTALL_READ ? readiness : null;
  }
  if (method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION && binding?.actionId === 'agents.models.list') {
    // Account membership discovery is a read phase of this admitted inventory
    // Action. Preserve its requester and exact installed Machine.
    return binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (method === RPC_METHODS.CAPABILITIES_DETECT && binding?.actionId === BOT_TEMPLATE_INSTANTIATE_ACTION_ID_V1
    && !reviewedChild && 'authentication' in binding && binding.sessionActionOrigin
    && (binding.authentication.kind === 'account' || binding.authentication.kind === 'terminal')) {
    // A native Copy can spend its root to detect the Agent on its own
    // installed Machine. The reviewed child remains the route for other readiness effects.
    return binding.accountId === binding.custodianAccountId
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && binding.sessionActionSource?.machineId === binding.machineId
      && binding.sessionActionSource.installationId === binding.installationId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (binding && isMachineAgentInventoryReadActionIdV1(binding.actionId)
    && (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
      || method === RPC_METHODS.CAPABILITIES_DETECT)) {
    // Both read phases spend the signed inventory root on its exact installation.
    return binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (method === RPC_METHODS.BASH || method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START
    || method === RPC_METHODS.DAEMON_AGENTS_INSTALL_READ || method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST
    || method === RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL
    || method === RPC_METHODS.CAPABILITIES_INVOKE && (binding?.actionId === 'machines.capabilities.install'
      || binding?.actionId === ACTION_OPERATION_TASK_RESPOND_ACTION_ID_V1)) {
    // These shared transports spend the original Action, never a method-wide
    // substitute. Home still verifies its signed arguments and exact principal.
    const matchingAction = method === RPC_METHODS.BASH ? binding?.actionId === 'machines.command.run'
      : method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START
        ? binding?.actionId === 'machines.agents.install' || binding?.actionId === 'machines.agents.uninstall'
        : method === RPC_METHODS.DAEMON_AGENTS_INSTALL_READ ? binding?.actionId === 'machines.agents.install.status'
        : method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST ? binding?.actionId === MACHINE_AGENT_INSTALL_LIST_ACTION_ID_V1
        : method === RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL ? binding?.actionId === 'machines.agents.install.cancel'
        : binding?.actionId === 'machines.capabilities.install' || binding?.actionId === ACTION_OPERATION_TASK_RESPOND_ACTION_ID_V1;
    return matchingAction && binding && binding.target.kind === 'machine'
      && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_PREPARE_BETWEEN) {
    return binding && isProjectWorkspaceSyncPreparationActionV1(binding.actionId)
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId ? binding.actionId : null;
  }
  if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE
    || method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATION_OBSERVE) {
    return binding && isWorkspaceSyncRelationshipWriteActionId(binding.actionId)
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      ? binding.actionId : null;
  }
  if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST
    || method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST) {
    const actionId = method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST
      ? 'workspace.sync.relationships.list' : 'workspace.sync.conflicts.list';
    return binding?.actionId === actionId
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? actionId : null;
  }
  if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE || method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT) {
    return binding && (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT
      ? isWorkspaceSyncConflictInspectActionIdV1(binding.actionId) : isWorkspaceSyncConflictResolveActionIdV1(binding.actionId))
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  if (binding?.actionId === 'session.agent.transition') {
    // Only installed transition stop/activation packets use this composite root.
    // The decrypted receiver still admits resume semantics, not fresh spawn.
    return method === RPC_METHODS.STOP_SESSION || method === RPC_METHODS.SPAWN_HAPPY_SESSION
      || method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE ? binding.actionId : null;
  }
  const signedSessionActionId = readSignedSessionRpcActionIdV1(resolveSocketRpcSessionAuthorization(method));
  if (signedSessionActionId !== undefined) {
    return binding?.actionId === signedSessionActionId && binding.target.kind === 'session' ? binding.actionId : null;
  }
  if (binding?.handoffPreflight) {
    const admission = binding.handoffAdmission;
    if (!admission || binding.actionId !== 'session.handoff' || binding.handoffContinuation
      || binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId) return null;
    const target = binding.machineId === admission.targetMachineId && binding.installationId === admission.targetInstallationId;
    const source = binding.machineId === admission.sourceMachineId && binding.installationId === admission.sourceInstallationId;
    // The workspace capture is the one effectful preflight: it runs only on the
    // admitted TARGET and confines a non-Manage requester to their own folder.
    return (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3
      || method === RPC_METHODS.DAEMON_SESSION_HANDOFF_WORKSPACE_CAPTURE_V3) && target
      || method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET && (source || target)
      ? 'session.handoff' : null;
  }
  const projectOutputReadMethod = binding && readProjectExecutionOutputMachineAdmissionMethodV1(binding.actionId);
  if (binding && projectOutputReadMethod) {
    // The installed output adapter derives the exact operation and terminal
    // attachment. Each phase still spends the same root's signed method/body;
    // this purpose does not grant another target or general terminal access.
    const exactTarget = binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId);
    return exactTarget && (method === ACTION_OPERATION_RPC_METHODS_V2.get || method === projectOutputReadMethod)
      ? binding.actionId : null;
  }
  if (method === ACTION_OPERATION_RPC_METHODS_V2.get && binding
    && isBotTemplateCopyOrUpdateActionIdV1(binding.actionId)
    && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
    && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)) {
    return binding.actionId;
  }
  if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
    if (!binding || binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId
      || (selectedTarget && (selectedTarget.machineId !== binding.machineId || selectedTarget.installationId !== binding.installationId))) return null;
    // The native Start and the plugin's host-reviewed Start child spend the
    // admission for this installation when checking the directory.
    const reviewedPluginStart = binding.actionId === ACTION_INVOKE_ACTION_ID_V1 && binding.contributedActionId !== undefined
      && reviewedChild?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && reviewedChild.role === 'actions.execute';
    return binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 || reviewedPluginStart ? SESSION_SPAWN_NEW_ACTION_ID_V1 : null;
  }
  if (method === RPC_METHODS.APPROVAL_REQUEST_DECIDE || method === RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED) {
    // This is the fresh reviewer's decision authority, not the Artifact's
    // immutable native execution origin (checked by the replay owner).
    if (!binding || binding.actionId !== 'approval.request.decide'
      || binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId
      || binding.sessionActionOrigin || binding.sessionActionSource || binding.workflowActionOrigin
      || binding.managedContinuation || binding.handoffAdmission || binding.handoffContinuation) return null;
    const reviewer = isApprovalDecisionReviewerBindingV1(binding);
    // Withdrawal spends the exact signed decision without promoting automation
    // to reviewer authority or permitting the private approved-effect replay.
    const withdrawal = method === RPC_METHODS.APPROVAL_REQUEST_DECIDE
      && 'authentication' in binding && binding.authentication.kind === 'terminal'
      && isApprovalWithdrawalDecisionV1(binding.approvalDecisionAdmission?.decision);
    return reviewer || withdrawal ? 'approval.request.decide' : null;
  }
  if (method === PROJECT_WORKER_STATUS_ACTION_ID_V1) {
    // Home admits the original Session root using the Worker status Action policy.
    // The unsigned RPC does not carry that authority.
    return binding?.actionId === method && binding.sessionActionOrigin && binding.sessionActionSource
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
      && (!selectedTarget || selectedTarget.machineId === binding.machineId && selectedTarget.installationId === binding.installationId)
      ? binding.actionId : null;
  }
  const declared = resolveMachineRpcRoutePolicy(method).actionSpecId;
  if (declared) return declared;
  // A signed source control Action spends only its own method. The method's route,
  // role and read facts stay with its policy row, and an unsigned call names no Action.
  if (binding?.actionId === method && isScmActionIdV1(method)) return method;
  const exactTransferTarget = binding?.target && (binding.target.kind === 'machine'
    ? binding.target.machineId === binding.machineId
    : binding.actionId === 'skills.found.read' || binding.actionId === 'skills.found.adopt');
  if (exactTransferTarget && (TRANSFER_CONTROL_OUTBOUND_METHODS as readonly string[]).includes(method)) {
    // These phases transport the same prepared capability. The admitted root,
    // exact installed target and signed phase body remain the Home authority.
    if (binding.actionId === 'skills.found.read' || binding.actionId === 'skills.found.adopt'
      || binding.actionId === 'skills.install' || binding.actionId === 'prompt_registry.install'
      || binding.actionId === 'daemon.filesystem.download' || binding.actionId === 'daemon.filesystem.copy') return binding.actionId;
  }
  if (exactTransferTarget && (TRANSFER_CONTROL_INBOUND_METHODS as readonly string[]).includes(method)
    && (binding.actionId === 'daemon.filesystem.upload' || binding.actionId === 'daemon.filesystem.copy')) return binding.actionId;
  if (method === RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_INIT
    || method === RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_CHUNK
    || method === RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_FINALIZE
    || method === RPC_METHODS.DAEMON_PROMPT_ASSETS_DOWNLOAD_ABORT) {
    // Found's byte transport spends its admitted root. Home still verifies the
    // exact method/body signature, current selected installation and principal.
    return binding && (binding.actionId === 'skills.found.read' || binding.actionId === 'skills.found.adopt')
      && (binding.target.kind === 'session' || binding.target.machineId === binding.machineId)
      ? binding.actionId : null;
  }
  if (method === MANAGED_ACTIVITY_READ_RPC_METHOD || method === MANAGED_ADMISSION_DRAIN_CONFIRM_RPC_METHOD) {
    // Private phases consume an accepted retained control root. Home proves
    // the exact guest/current row; this projection grants no guest authority.
    return binding?.actionId === 'machines.managed.power.set' || binding?.actionId === 'machines.managed.delete'
      ? binding.actionId : null;
  }
  if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT
    || method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_PREPARE
    || method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_BOOTSTRAP_RELEASE) {
    const admission = binding?.handoffAdmission;
    const isContinuation = binding?.actionId === 'session.handoff.prepare_target' && binding.handoffContinuation
      && admission && binding.machineId === admission.targetMachineId
      && binding.installationId === admission.targetInstallationId
      && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId;
    const isAcceptedRoot = method !== RPC_METHODS.DAEMON_WORKSPACE_SYNC_TARGET_REPLACEMENT_PREFLIGHT
      && selectedTarget && binding?.actionId === 'session.handoff' && !binding.handoffContinuation && !binding.handoffPreflight
      && admission && binding.machineId === admission.sourceMachineId
      && binding.installationId === admission.sourceInstallationId
      && selectedTarget.machineId === admission.targetMachineId
      && selectedTarget.installationId === admission.targetInstallationId;
    return isContinuation || isAcceptedRoot ? 'session.handoff.prepare_target' : null;
  }
  if (method !== RPC_METHODS.SPAWN_HAPPY_SESSION && method !== RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE) return null;
  const admission = binding?.handoffAdmission;
  const target = selectedTarget ?? binding;
  const isAcceptedRoot = selectedTarget && binding?.actionId === 'session.handoff' && !binding.handoffContinuation
    && binding.machineId === admission?.sourceMachineId && binding.installationId === admission?.sourceInstallationId;
  const isChild = binding?.handoffContinuation && binding.actionId === 'session.spawn_new';
  if (!admission || !target || !isAcceptedRoot && !isChild
    || target.machineId !== admission.targetMachineId || target.installationId !== admission.targetInstallationId) return null;
  return 'session.spawn_new';
}

/**
 * Session authority a restricted Runner principal needs for this method, read
 * from the method's own canonical route policy row. A method without a row, or
 * whose row declares no authority, is not reachable by a Runner principal.
 */
export function resolveEphemeralRunnerMachineRpcAuthority(
  method: string,
): EphemeralRunnerMachineRpcAuthority | null {
  return POLICY_BY_METHOD.get(method)?.ephemeralRunnerAuthority ?? null;
}

export function isMachineRpcDirectRoutePolicy(policy: Pick<MachineRpcRoutePolicyV1, 'routeClass'>): boolean {
  return policy.routeClass === 'direct_ephemeral';
}

export function resolveMachineRpcRelayFallbackDecision(input: Readonly<{
  policy: Pick<MachineRpcRoutePolicyV1, 'relayFallback'>;
  deploymentKind: MachineRpcRelayFallbackDeploymentKind;
  relayEnabled?: boolean;
  caps?: unknown;
}>): MachineRpcRelayFallbackDecision {
  const relayFallback = input.policy.relayFallback;
  if (!relayFallback) {
    return { ok: false, routeKind: 'server_relay', reasonCode: 'relay_fallback_not_supported' };
  }
  if (!input.relayEnabled) {
    return { ok: false, routeKind: 'server_relay', reasonCode: 'relay_disabled_by_policy' };
  }
  if (!input.caps) {
    return { ok: false, routeKind: 'server_relay', reasonCode: 'relay_caps_required' };
  }
  const caps = MachineLiveStreamRelayCapsV1Schema.safeParse(input.caps);
  if (!caps.success) {
    return { ok: false, routeKind: 'server_relay', reasonCode: 'invalid_relay_caps' };
  }
  return { ok: true, routeKind: 'server_relay', caps: caps.data, policy: relayFallback };
}

function isValidRelayFallbackPolicy(policy: MachineRpcRoutePolicyV1): boolean {
  const relayFallback = policy.relayFallback;
  if (!relayFallback) return true;
  return DAEMON_VOICE_AUDIO_DIRECT_METHOD_SET.has(policy.method)
    && policy.routeClass === 'direct_ephemeral'
    && relayFallback.flowKind === 'daemon_voice_audio'
    && relayFallback.defaultSharedServerMode === 'disabled'
    && relayFallback.authorizationRequired === true
    && relayFallback.relayCapsRequired === true
    && relayFallback.meteringRequired === true
    && relayFallback.lifecycleReceiptRequired === true
    && relayFallback.capProfile === DAEMON_VOICE_AUDIO_RELAY_CAP_PROFILE_ID;
}

export function validateMachineRpcRoutePolicies(
  policies: readonly MachineRpcRoutePolicyV1[] = MACHINE_RPC_ROUTE_POLICIES,
): MachineRpcRoutePolicyValidationResult {
  const registeredMethods = new Set(collectRegisteredMachineRpcMethods());
  const seen = new Set<string>();
  const duplicateMethods = new Set<string>();
  const unknownMethods = new Set<string>();
  const invalidMethods = new Set<string>();

  for (const policy of policies) {
    if (seen.has(policy.method)) {
      duplicateMethods.add(policy.method);
    }
    seen.add(policy.method);
    if (!registeredMethods.has(policy.method)) {
      unknownMethods.add(policy.method);
    }
    if (policy.ownerPacket !== 'PMS-5' || !policy.rationale.trim()) {
      invalidMethods.add(policy.method);
    }
    if (policy.routeClass === 'server_required' && !policy.serverRequiredReason) {
      invalidMethods.add(policy.method);
    }
    if (policy.routeClass !== 'server_required' && policy.serverRequiredReason) {
      invalidMethods.add(policy.method);
    }
    if (isMachineRpcDirectRoutePolicy(policy) && policy.rpcClassification === 'advisory_unclassified') {
      invalidMethods.add(policy.method);
    }
    if (isMachineRpcDirectRoutePolicy(policy) && (!policy.scope.accountRequired || !policy.scope.machineRequired || policy.scope.serverRequired)) {
      invalidMethods.add(policy.method);
    }
    if (!isValidRelayFallbackPolicy(policy)) {
      invalidMethods.add(policy.method);
    }
  }

  const missingMethods = [...registeredMethods].filter((method) => !seen.has(method)).sort();
  return {
    ok: missingMethods.length === 0
      && unknownMethods.size === 0
      && duplicateMethods.size === 0
      && invalidMethods.size === 0,
    policies,
    missingMethods,
    unknownMethods: [...unknownMethods].sort(),
    duplicateMethods: [...duplicateMethods].sort(),
    invalidMethods: [...invalidMethods].sort(),
  };
}

export function validateMachineRpcGrantAllowedMethods(methods: readonly string[]): Readonly<
  | { ok: true }
  | { ok: false; reasonCode: 'machine_rpc_requires_pms5_classification' | 'machine_rpc_method_server_required'; method: string }
>;
export function validateMachineRpcGrantAllowedMethods(
  methods: readonly string[],
  policies: readonly MachineRpcRoutePolicyV1[],
): Readonly<
  | { ok: true }
  | { ok: false; reasonCode: 'machine_rpc_requires_pms5_classification' | 'machine_rpc_method_server_required'; method: string }
>;
export function validateMachineRpcGrantAllowedMethods(
  methods: readonly string[],
  policies?: readonly MachineRpcRoutePolicyV1[],
): Readonly<
  | { ok: true }
  | { ok: false; reasonCode: 'machine_rpc_requires_pms5_classification' | 'machine_rpc_method_server_required'; method: string }
> {
  const policyMap = policies ? createPolicyMap(policies) : POLICY_BY_METHOD;
  for (const method of methods) {
    const policy = policyMap.get(method) ?? resolveMachineRpcRoutePolicy(method);
    if (policy.serverRequiredReason === 'unclassified') {
      return { ok: false, reasonCode: 'machine_rpc_requires_pms5_classification', method };
    }
    if (isMachineRpcDirectRoutePolicy(policy) && policy.rpcClassification === 'advisory_unclassified') {
      return { ok: false, reasonCode: 'machine_rpc_requires_pms5_classification', method };
    }
    if (!isMachineRpcDirectRoutePolicy(policy)) {
      return { ok: false, reasonCode: 'machine_rpc_method_server_required', method };
    }
  }
  return { ok: true };
}
