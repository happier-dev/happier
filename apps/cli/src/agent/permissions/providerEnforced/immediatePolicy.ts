import { projectActionFailureForAgentV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionModeKind } from '@happier-dev/agents';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import { MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1 } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import type { AgentSessionConfigurationSnapshotV1 } from '@happier-dev/protocol/runtime/agentSessionV1';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE, PLAN_WRITE_REFUSED_REASON_V1, READ_ONLY_WRITE_REFUSED_REASON_V1, type WorkspaceWriteRefusalReasonV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2/subAgentFamilies';

import type { AcpPermissionCallContext, AcpPermissionCausalAuthority } from '@/agent/acp/permissions/acpPermissionHandler';
import type { ExecutionRunPermissionInteractionMode, ExecutionRunPermissionInteractionRequestKind } from '@/agent/executionRuns/policy/executionRunPermissionInteractionPolicy';
import { resolveHappierActionInvocation, resolveProviderPermissionForHappierAction } from '@/agent/tools/happierTools/resolveHappierActionForMcpToolName';
import type { PermissionMode } from '@/api/types';
import { MCP_WATCH_TOOL_NAME } from '@/mcp/resources/watchToolName';
import { isManagedMcpTransportTool, isMcpToolOutsideCatalog, resolveMcpToolIdentity, type McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';

import { applyAllowedToolsToAllowlist } from '../applyPermissionAllowlistUpdates';
import type { PermissionResult } from '../BasePermissionHandler';
import { applySessionModePermissionCeiling } from '@happier-dev/agents/sessionModes';
import { resolveCausalPermissionMode } from '../causalPermissionMode';
import { PLAN_HOLD_AGENT_GUIDANCE } from '../happierActionPermission';
import { filterAutomaticPermissionDecision, isNativeSessionAnswerRecorded, resolveNativePermissionImmediateDecision } from '../nativePermissionChoice';
import { isNativePlanExit } from '../nativePlanExit';
import { isToolAllowedForSession } from '../permissionToolIdentifier';
import {
  isNativeSkillPermissionToolName,
  isPermissionGuardToolName,
  isSharedPermissionSafeToolName,
  isSharedPermissionWriteLikeToolName,
} from '../permissionTaxonomy';
import { isAgentStructuredQuestionRequest, resolveAgentRequestKind } from '../requestKind';
import { isDefaultReadOnlyToolName } from '../writeLikeToolNameHeuristics';
import { readHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { isOutwardOrDestructiveShellCommand, isReadOnlyWorkspaceShellCommand, isWorkspaceShellToolName, isWorkspaceWriteEffectByRole } from '../workspaceWritePolicy';
import { resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';

export type RunToolPolicyOptions = Readonly<{
  permissionMode: string;
  cwd?: string;
  allowedTools?: AgentSessionConfigurationSnapshotV1['allowedTools'];
  unlistedTools?: AgentSessionConfigurationSnapshotV1['unlistedTools'];
  workspaceWrites?: RoleWorkspaceWritesV1;
  causalPermissionAuthority?: AcpPermissionCausalAuthority;
  reviewVerification?: Parameters<typeof resolveProviderPermissionForHappierAction>[0]['reviewVerification'];
  getMcpToolContext?: () => McpToolPolicyContext | null;
}>;

type RunToolPolicy = Readonly<RunToolPolicyOptions & {
  isListed(toolName: string, input: unknown): boolean;
}>;

export function prepareRunToolPolicy(options: RunToolPolicyOptions): RunToolPolicy {
  const identifiers = new Set<string>();
  applyAllowedToolsToAllowlist(identifiers, options.allowedTools);
  return { ...options, isListed: (toolName, input) => isToolAllowedForSession(identifiers, toolName, input) };
}

export type ToolPermissionCallContext = AcpPermissionCallContext & Readonly<{
  source?: string | null;
  runToolPolicy?: RunToolPolicy;
  readRunInteractionMode?: (kind: ExecutionRunPermissionInteractionRequestKind) =>
    ExecutionRunPermissionInteractionMode | undefined;
}>;

function isHostWorkspaceEffect(context?: ToolPermissionCallContext): boolean {
  return context?.origin === 'host_acp_fs_write' || context?.origin === 'host_acp_terminal';
}

type SessionToolPolicy = Readonly<{
  nativeSandboxOn?: boolean;
  readCallerSession: NonNullable<Parameters<typeof resolveProviderPermissionForHappierAction>[0]['readCallerSession']>;
  readConfinement(): 'listed' | 'denied' | undefined;
  acceptsListedToolApproval: boolean;
  isAlwaysAutoApproved(): boolean;
  isTitleDenied(): boolean;
  readWorkspaceWrites(): RoleWorkspaceWritesV1 | undefined;
}>;

type ToolPermissionModeInput = Readonly<{
  context?: ToolPermissionCallContext;
  currentMode: PermissionMode;
  sessionModeKind?: SessionModeKind | null;
  run?: RunToolPolicy;
}>;

function resolveToolPermissionMode(input: ToolPermissionModeInput) {
  const { context } = input;
  const run = context?.runToolPolicy ?? input.run;
  const causalContext = !Object.hasOwn(context ?? {}, 'causalPermissionAuthority')
    && Object.hasOwn(run ?? {}, 'causalPermissionAuthority')
    ? { ...context, causalPermissionAuthority: run?.causalPermissionAuthority }
    : context;
  const sessionModeKind = run ? null : input.sessionModeKind ?? (input.currentMode === 'plan' ? 'plan' : null);
  // The attached Run's own mode is bounded by the turn authority admitted by the Run host.
  const effective = resolveCausalPermissionMode({
    currentPermissionMode: run ? executionRunPermissionIntentV1(run.permissionMode)
      : applySessionModePermissionCeiling(input.currentMode, sessionModeKind),
    context: causalContext,
  });
  return { effective, sessionModeKind, run };
}

export function resolvePermissionModeAfterPlan(
  input: ToolPermissionModeInput & Partial<Pick<SessionToolPolicy, 'readConfinement' | 'readWorkspaceWrites'>>,
): PermissionMode | undefined {
  const { effective, run } = resolveToolPermissionMode(input);
  if (!effective.ok || run?.unlistedTools === 'deny' || run?.workspaceWrites === 'deny'
    || input.readConfinement?.() !== undefined || input.readWorkspaceWrites?.() === 'deny') return undefined;
  return effective.effectiveMode;
}

export function readToolPermissionFacts(input: ToolPermissionModeInput & Readonly<{
  toolName: string;
  readMcpToolContext: () => McpToolPolicyContext | null;
}>) {
  const { context } = input;
  const nativePlanExit = isNativePlanExit(input.toolName);
  const { effective, sessionModeKind, run } = resolveToolPermissionMode(input);
  const constrainedMode = (mode: string, ceiling: PermissionMode) => resolveEffectivePermissionMode({
    currentMode: executionRunPermissionIntentV1(mode),
    admittedPermissionCeiling: parseAgentPermissionIntentV1Alias(ceiling),
  });
  const permissionMode = effective.ok ? effective.effectiveMode : undefined;
  const mcpPolicy = context?.mcpToolPolicy;
  const mcpContext = mcpPolicy ? mcpPolicy.readContext() : run?.getMcpToolContext?.() ?? input.readMcpToolContext();
  const managedTransport = context?.requireExplicitApproval !== 'provider'
    && !mcpPolicy?.selectedTool && isManagedMcpTransportTool(input.toolName, mcpContext);
  const mcpMode = permissionMode && mcpPolicy ? constrainedMode(mcpPolicy.permissionMode, permissionMode) : null;
  const mcpTool = permissionMode && !managedTransport
    ? resolveMcpToolIdentity({ toolName: input.toolName, context: mcpContext, selectedTool: mcpPolicy?.selectedTool,
        ownWork: mcpPolicy?.ownWork, permissionMode: parseAgentPermissionIntentV1Alias(mcpMode?.ok ? mcpMode.effectiveMode : permissionMode) ?? 'default' })
    : null;
  return { effective, sessionModeKind, run, mcpContext, mcpTool, managedTransport, nativePlanExit };
}

export function denyWithReasonCode(reasonCode: string, detail?: string): PermissionResult {
  return { decision: 'denied', reasonCode, rationale: detail ? `${reasonCode}: ${detail}` : reasonCode };
}

const READ_ONLY_PLAN_EXIT_ANSWER = 'This Session is read-only and stays so. There is no plan to approve; finish and report your findings.';

/**
 * Some Agents run Read only in their own plan mode, which ends by asking a person to approve a plan. Nobody chose
 * Plan here, so the Agent is told at once. Only an offer whose refusal can carry that explanation is answered.
 */
function isPlanExitInReadOnly(nativePlanExit: boolean, mode: PermissionMode, chosenMode: string | null, context: ToolPermissionCallContext | undefined): boolean {
  return nativePlanExit && mode === 'read-only' && chosenMode !== 'plan'
    && context?.nativeChoices?.choices.some(choice => choice.decision === 'denied' && choice.allowsFeedback === true) === true;
}

export function deniesHostMediatedFsWrites(mode: PermissionMode): mode is 'read-only' | 'plan' {
  return mode === 'read-only' || mode === 'plan';
}

function workspaceWriteRefusalReason(mode: 'read-only' | 'plan'): WorkspaceWriteRefusalReasonV1 {
  return mode === 'read-only' ? READ_ONLY_WRITE_REFUSED_REASON_V1 : PLAN_WRITE_REFUSED_REASON_V1;
}

/**
 * Whether an earlier answer for the whole Session may decide this call. Read only and Plan are the person's newer
 * choice, so there it covers only calls known to read.
 */
export function sessionGrantCountsNow(
  facts: Pick<ReturnType<typeof readToolPermissionFacts>, 'effective' | 'run' | 'nativePlanExit'>, toolName: string, toolInput: unknown,
): boolean {
  if (!facts.effective.ok || facts.nativePlanExit) return false;
  if (!deniesHostMediatedFsWrites(facts.effective.effectiveMode)) return true;
  const command = ['bash', 'shell', 'execute'].includes(toolName.trim().toLowerCase()) ? extractShellCommand(toolInput) : null;
  return command ? isReadOnlyWorkspaceShellCommand(command, facts.run?.cwd ?? readHostedSessionScope()?.workingDirectory, toolInput)
    : isSharedPermissionSafeToolName(toolName) || isDefaultReadOnlyToolName(toolName);
}

/** The one check that lets an earlier Session answer decide a request, new or already waiting, in a Session or a Run. */
export function resolveSessionAnswer(input: Readonly<{
  toolName: string;
  toolInput: unknown;
  context?: ToolPermissionCallContext;
  facts: ReturnType<typeof readToolPermissionFacts>;
  recorded: Pick<ReadonlySet<string>, 'has'> & Iterable<string>;
}>): PermissionResult | null {
  const { toolName, toolInput, context, facts, recorded } = input;
  if (!facts.effective.ok || context?.requireExplicitApproval
    || !sessionGrantCountsNow(facts, toolName, toolInput)) return null;
  // The Agent only hears a single yes, so the Session answer is repeated here. MCP tools follow the rule below.
  if (!toolName.startsWith('mcp__') && isNativeSessionAnswerRecorded(context?.nativeChoices, recorded)) {
    return resolveNativePermissionImmediateDecision({ decision: 'approved' }, context?.nativeChoices, 'session_grant');
  }
  if (!isToolAllowedForSession(recorded, toolName, toolInput)) return null;
  // An MCP name is the whole approved subject: one server, one tool. Any other native prompt can ask for
  // more under the same name, and a catalog tool that doesn't resolve may be turned off, so those ask again.
  return resolveNativePermissionImmediateDecision(
    { decision: context?.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE ? 'approved' : 'approved_for_session' },
    context?.nativeChoices, facts.mcpTool ?? (isMcpToolOutsideCatalog(toolName, facts.mcpContext) ? 'session_grant' : null));
}

export function readWorkspaceWriteToolCeiling(
  toolName: string,
  toolInput: unknown,
  facts: ReturnType<typeof readToolPermissionFacts>,
  sessionWorkspaceWrites?: RoleWorkspaceWritesV1,
  detachedRun?: RunToolPolicy,
): 'deny' | 'ask' | 'read' | undefined {
  const { run, mcpTool } = facts;
  const workspaceWrites = resolveWorkspaceWritesV1(run?.workspaceWrites, detachedRun?.workspaceWrites, sessionWorkspaceWrites);
  const cwd = run?.cwd ?? detachedRun?.cwd ?? readHostedSessionScope()?.workingDirectory;
  if (workspaceWrites !== 'ask' && workspaceWrites !== 'deny') return undefined;
  if (isWorkspaceWriteEffectByRole({ toolName, toolInput, cwd, mcpEffectClass: mcpTool?.decision.effectClass })) return workspaceWrites;
  if (workspaceWrites === 'ask' && !mcpTool && isWorkspaceShellToolName(toolName)) return 'read';
  return undefined;
}

/** The same immediate decision consumes the admitted facts in both lifetimes. */
export function resolveImmediateToolPermission(input: Readonly<{
  toolName: string;
  toolInput: unknown;
  context?: ToolPermissionCallContext;
  facts: ReturnType<typeof readToolPermissionFacts>;
  session?: SessionToolPolicy;
  detachedRun?: RunToolPolicy;
  workspaceWriteToolCeiling?: ReturnType<typeof readWorkspaceWriteToolCeiling> | null;
}>): PermissionResult | null {
  const { context, facts, toolName, toolInput, session, detachedRun } = input;
  const run = context?.runToolPolicy ?? detachedRun;
  const hostWorkspaceEffect = isHostWorkspaceEffect(context);
  const deny = (reasonCode: string): PermissionResult => session || hostWorkspaceEffect
    ? denyWithReasonCode(reasonCode) : { decision: 'denied', reasonCode };
  const native = (decision: PermissionResult | null, policy?: Parameters<typeof resolveNativePermissionImmediateDecision>[2]) =>
    resolveNativePermissionImmediateDecision(
      filterAutomaticPermissionDecision(decision, facts.nativePlanExit || Boolean(context?.requireExplicitApproval)),
      context?.nativeChoices, policy);
  if (!context?.nativeChoices && isAgentStructuredQuestionRequest({ toolName, source: context?.source })) return null;
  if (!facts.effective.ok) {
    return native(run && !hostWorkspaceEffect
      ? { decision: 'denied', reasonCode: facts.effective.reason }
      : deny(facts.effective.reason));
  }
  const mode = facts.effective.effectiveMode;
  if (isPlanExitInReadOnly(facts.nativePlanExit, mode, run ? run.permissionMode : facts.sessionModeKind, context)) {
    return native({ decision: 'denied', rationale: READ_ONLY_PLAN_EXIT_ANSWER });
  }
  const planning = facts.sessionModeKind === 'plan';
  const refusePlanEffect = (): PermissionResult => ({ ...denyWithReasonCode('permission_exceeds_ceiling', PLAN_HOLD_AGENT_GUIDANCE),
    storedRefusalReason: PLAN_WRITE_REFUSED_REASON_V1 });
  const selectedTool = context?.mcpToolPolicy?.selectedTool;
  const { mcpTool, mcpContext } = facts;
  if (facts.managedTransport) {
    return resolveNativePermissionImmediateDecision({ decision: 'approved' }, context?.nativeChoices, 'managed_mcp_transport');
  }
  if (!mcpTool && selectedTool?.appVisibility !== undefined) return native(deny(MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1));

  // The Session's mounted tools can return a typed refusal where the Agent reads the tool result.
  const canForwardHappierTool = () => session && !run && !context?.requireExplicitApproval && !selectedTool
    && mcpContext?.hasManagedHappierMcp && toolName.startsWith(formatMcpToolWireNameV1('happier', ''));
  const forwardHappierTool = () => native({ decision: 'approved' }, 'managed_mcp_transport');
  const listed = run?.isListed(toolName, toolInput);
  const primaryListed = detachedRun && detachedRun !== run ? detachedRun.isListed(toolName, toolInput) : listed;
  const confinement = session?.readConfinement();
  if (confinement === 'denied' || (run?.unlistedTools === 'deny' && !listed)
    || (detachedRun?.unlistedTools === 'deny' && !primaryListed)) {
    const forwarded = canForwardHappierTool() && toolName !== formatMcpToolWireNameV1('happier', MCP_WATCH_TOOL_NAME)
      ? forwardHappierTool() : null;
    return forwarded
      ?? native(session || hostWorkspaceEffect ? deny('unlisted_tool_denied') : { decision: 'denied' });
  }
  const cwd = run?.cwd ?? detachedRun?.cwd ?? readHostedSessionScope()?.workingDirectory;
  const writeCeiling = input.workspaceWriteToolCeiling === undefined
    ? readWorkspaceWriteToolCeiling(toolName, toolInput, facts, session?.readWorkspaceWrites(), detachedRun)
    : input.workspaceWriteToolCeiling;
  const asksWorkspaceWrite = writeCeiling === 'ask';
  if (writeCeiling === 'deny') {
    const forwarded = canForwardHappierTool() && resolveHappierActionInvocation({ toolName, input: toolInput })
      ? forwardHappierTool() : null;
    if (forwarded) return forwarded;
    return native(session || hostWorkspaceEffect ? deny('workspace_write_denied') : { decision: 'denied' });
  }
  if (session?.isTitleDenied()) return native(deny('session_title_updates_disabled'));
  if (hostWorkspaceEffect && deniesHostMediatedFsWrites(mode)) {
    return native(planning ? refusePlanEffect() : { ...deny('permission_exceeds_ceiling'), storedRefusalReason: workspaceWriteRefusalReason(mode) });
  }

  const action = resolveProviderPermissionForHappierAction({
    toolName, input: toolInput, permissionMode: mode, sessionModeKind: facts.sessionModeKind,
    readCallerSession: session?.readCallerSession,
    callerIsSession: session !== undefined && run === undefined,
    callerIsDetachedRun: session === undefined && detachedRun !== undefined && context?.runToolPolicy === undefined,
    reviewVerification: planning ? undefined : detachedRun?.reviewVerification
      ?? (context?.causalPermissionAuthority?.kind === 'admittedSessionInputV1'
        ? context.causalPermissionAuthority.reviewVerification : undefined),
  });
  if ('unavailable' in action) {
    const failure = projectActionFailureForAgentV1({
      ok: false, errorCode: 'action_disabled', error: 'Action is disabled', details: action.unavailable,
    });
    return native({ decision: 'denied', reasonCode: action.unavailable.reason, rationale: failure.error });
  }
  if (run?.permissionMode.trim().toLowerCase() === 'no_tools'
    && !(facts.effective.authority === 'admittedSessionInputV1' && action.decision === 'denied')) {
    return native({ decision: isSharedPermissionSafeToolName(toolName) ? 'approved' : 'denied' });
  }
  if ('forwardToBridge' in action && !mcpTool && !selectedTool && context?.requireExplicitApproval !== true) {
    return resolveNativePermissionImmediateDecision({ decision: 'approved' }, context?.nativeChoices, 'managed_mcp_transport');
  }
  if (action.decision) {
    if (action.decision === 'denied' && facts.effective.authority === 'admittedSessionInputV1' && canForwardHappierTool()) {
      return forwardHappierTool();
    }
    const { actionId: _actionId, ...decision } = action;
    return native(decision, action);
  }

  if (mcpTool) {
    if (mcpTool.decision.approval === 'deny') {
      if (planning && mcpTool.decision.source === 'permission_mode') return native(refusePlanEffect(), mcpTool);
      return native(deny(mcpTool.decision.exposed ? 'permission_exceeds_ceiling' : 'permission_denied'), mcpTool);
    }
    // A configured tool list admits eligibility. Only the occurrence owner can supply a prior grant.
    return native(mcpTool.decision.approval === 'allow' && !asksWorkspaceWrite ? { decision: 'approved' } : null, mcpTool);
  }

  if (planning && isGenericSubAgentToolName(toolName.trim())) {
    return context?.nativeSubagentInheritsPlan && context.nativeChoices
      ? native({ decision: 'approved' }, 'native_plan_subagent')
      : native(refusePlanEffect());
  }

  // ACP providers ask about their native edit when required. Their host file write
  // follows the same decision in a Session and a Run, after the restrictions above.
  if (context?.origin === 'host_acp_fs_write' && toolName === 'writeTextFile') {
    return asksWorkspaceWrite ? null : native({ decision: 'approved' });
  }

  const lower = toolName.trim().toLowerCase();
  const shell = isWorkspaceShellToolName(toolName);
  // The Run's own list covers this call. A native answer must not remember a broader grant in the Agent.
  const approveListed = () => native({ decision: context?.nativeChoices ? 'approved' : 'approved_for_session' }, 'tool_list');
  if (deniesHostMediatedFsWrites(mode)) {
    // Loading a native skill does not write to the workspace, but its own tool permissions can matter.
    if (!run && isNativeSkillPermissionToolName(toolName)) return null;
    // The effect of an unclassified external MCP tool is unknown. Plan needs a fresh answer.
    if (planning && lower.startsWith('mcp__')) return null;
    // Native plan approval and unclassified external MCP offers keep their existing interaction.
    if (!run && (resolveAgentRequestKind(toolName) === 'user_action' || lower.startsWith('mcp__'))) {
      return session?.isAlwaysAutoApproved() ? native({ decision: 'approved' }) : null;
    }
    if (isSharedPermissionSafeToolName(toolName)) {
      return listed && (context?.nativeChoices || context?.runToolPolicy) ? approveListed() : native({ decision: 'approved' });
    }
    if (listed && lower.startsWith('mcp__')) return native({ decision: 'approved_for_session' });
    const command = shell ? extractShellCommand(toolInput) : null;
    if (command && isReadOnlyWorkspaceShellCommand(command, cwd, toolInput)) {
      return native({ decision: 'approved' }, 'workspace_read');
    }
    if (!lower || isPermissionGuardToolName(lower) || isSharedPermissionWriteLikeToolName(lower)) {
      if (planning) return native(refusePlanEffect());
      return native({
        decision: 'denied',
        storedRefusalReason: workspaceWriteRefusalReason(mode),
        ...(session && !run ? {
          reasonCode: 'permission_exceeds_ceiling',
          rationale: mode === 'read-only'
            ? 'Read only refused this write. Change Permissions to a mode that allows writes.'
            : 'Plan refused this write. Exit Plan in the Mode picker to allow writes.',
        } : {}),
      });
    }
    return native({ decision: 'approved' });
  }
  if (writeCeiling === 'read') return native({ decision: 'approved' }, 'workspace_read');
  if (!run) {
    if (asksWorkspaceWrite) return null;
    if ((mode === 'yolo' || mode === 'bypassPermissions') && resolveAgentRequestKind(toolName) === 'permission') {
      if (!confinement && shell && context?.nativeChoices && !session?.nativeSandboxOn
        && context.followsSessionPolicy && facts.effective.authority === 'admittedSessionInputV1'
        && !facts.effective.sourceAuthority) {
        const candidate = context.buildNativeChoices?.fullAccessAnswer;
        if (context.requireExplicitApproval === 'provider' && candidate) {
          return resolveNativePermissionImmediateDecision(candidate, context.nativeChoices, 'session_full_access');
        }
        // Codex keeps its starting policy in flight and defers the exact offer to this owner.
        if (mode === 'yolo' && context.nativeChoices.source === 'codex') {
          return native({ decision: 'approved' }, 'session_full_access');
        }
      }
      if (context?.hostPermissionIntent) return native({ decision: 'approved' }, 'session_full_access');
      const listedRead = confinement === 'listed' && session?.acceptsListedToolApproval
        && context?.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE && isDefaultReadOnlyToolName(toolName);
      return native({ decision: 'approved' }, listedRead ? 'tool_list' : undefined);
    }
    return session?.isAlwaysAutoApproved() ? native({ decision: 'approved' }) : null;
  }
  const automatic = mode === 'yolo' || mode === 'safe-yolo';
  if (asksWorkspaceWrite) return null;
  // With the Agent's own choices, an automatic mode decides a listed tool like an unlisted one.
  const ignoresList = automatic && Boolean(context?.nativeChoices);
  if (!ignoresList && isSharedPermissionSafeToolName(toolName)) {
    return listed && (context?.nativeChoices || context?.runToolPolicy) ? approveListed() : native({ decision: 'approved' });
  }
  if (!ignoresList && listed) return approveListed();
  if (automatic) {
    if (mode === 'safe-yolo' && shell) {
      const command = extractShellCommand(toolInput);
      if (!command || isOutwardOrDestructiveShellCommand(command)) return null;
    }
    return native({ decision: 'approved' }, 'execution_run');
  }
  return null;
}

/** Applies the Run host's pending-request disposition after the common policy asks. */
export function resolvePendingRunToolPermission(
  toolName: string,
  context: ToolPermissionCallContext | undefined,
  mcpTool: ReturnType<typeof resolveMcpToolIdentity>,
): PermissionResult | null {
  const question = !context?.nativeChoices && isAgentStructuredQuestionRequest({ toolName, source: context?.source });
  const hostPermission = isHostWorkspaceEffect(context) && Boolean(context?.requireExplicitApproval);
  const mode = context?.readRunInteractionMode?.(question ? 'question' : hostPermission ? 'host_permission' : 'permission');
  if (mode === 'interaction_unavailable' && hostPermission) return denyWithReasonCode('execution_run_interaction_unavailable');
  if (mode === 'interaction_unavailable' && context?.nativeChoices) {
    return resolveNativePermissionImmediateDecision(
      { decision: 'denied', reasonCode: 'execution_run_interaction_unavailable' }, context.nativeChoices);
  }
  if (mode === 'interaction_unavailable'
    || (question && (mode === 'deterministic' || mode === 'fail_closed'))) {
    throw Object.assign(new Error('Execution-run permission interaction target is unavailable'),
      { code: 'execution_run_interaction_unavailable' });
  }
  const asksForMcpTool = mcpTool?.decision.approval === 'ask';
  if (mode === 'fail_closed' || (mode === 'deterministic' && (!context?.nativeChoices || asksForMcpTool))) {
    return resolveNativePermissionImmediateDecision(
      asksForMcpTool || hostPermission ? denyWithReasonCode('permission_denied') : { decision: 'denied' }, context?.nativeChoices);
  }
  return null;
}
