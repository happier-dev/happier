/**
 * ProviderEnforcedPermissionHandler
 *
 * ACP permission handler that only bridges provider permission requests to Happier UI.
 *
 * Provider-native permission policy remains authoritative for provider operations. Happier only
 * applies its own mode to host-mediated capabilities that bypass provider enforcement, such as
 * the ACP filesystem bridge.
 */

import { logger } from '@/ui/logger';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { PermissionMode } from '@/api/types';
import {
  BasePermissionHandler,
  resolvePermissionRequestOwner,
  type PermissionRequestPushSender,
  type PendingRequest,
  type PermissionResult,
} from '@/agent/permissions/BasePermissionHandler';
import type { ToolNormalizationSourceV3 } from '@happier-dev/protocol/tools/v2/meta';
import type { SessionPermissionDecisionRequest } from '@happier-dev/plugin-sdk/sessions';
import { resolveProviderPermissionForHappierAction } from '@/agent/tools/happierTools/resolveHappierActionForMcpToolName';
import { SESSION_PENDING_SEND_NOW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import type { AccountSettings, CodingPromptBehaviorV1 } from '@happier-dev/protocol';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import {
  isSharedPermissionSafeToolName,
  SHARED_PROVIDER_ENFORCED_SAFE_TOOL_NAME_SEGMENTS,
} from '../permissionTaxonomy';
import { shouldDenyAgentSessionTitleToolCall } from '../codingPromptTitlePermission';
import { normalizePermissionRequestOwner, type PermissionRequestOwner } from '../permissionRequestOwner';
import { isAgentStructuredQuestionRequest, resolveAgentRequestKind } from '../requestKind';
import { resolveCausalPermissionMode } from '../causalPermissionMode';
import { isWorkspaceWriteDeniedByRole } from '../workspaceWritePolicy';
import type { PermissionRequestCoordinatorContext } from '../permissionRequestCoordinator';
import { isManagedMcpTransportTool, prepareMcpToolCatalog, resolveMcpToolIdentity, type McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { parseSessionPermissionModeAlias } from '@happier-dev/protocol/sessions/metadata/permission-modes';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1 } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import { applyNativePermissionImmediateDecision, filterAutomaticPermissionDecision, resolveNativePermissionImmediateDecision } from '../nativePermissionChoice';

export type { PermissionResult, PendingRequest };

type HandlerOpts = Readonly<{
  requestCoverage?: import('@happier-dev/agents').AgentStateRequestCoverageOptions;
  pushSender?: PermissionRequestPushSender | null;
  getAccountSettings?: (() => AccountSettings | null) | null;
  getCodingPromptBehavior?: (() => CodingPromptBehaviorV1 | null) | null;
  getWorkspaceWrites?: (() => 'allow' | 'deny' | undefined) | null;
  getMcpToolContext?: (() => McpToolPolicyContext | null) | null;
  getAccountSettingsSecretsReadKeys?: (() => ReadonlyArray<Uint8Array | null | undefined>) | null;
  onAbortRequested?: (() => void | Promise<void>) | null;
  toolTrace?: (() => ToolNormalizationSourceV3 | null) | null;
  alwaysAutoApproveToolNameIncludes?: ReadonlyArray<string>;
  isMediatorPluginCurrent?: ((pluginId: string) => boolean) | null;
  isMediatorContributionCurrent?: ((mediator: Readonly<{
    pluginId: string;
    contributionLocalId: string;
  }>) => boolean) | null;
}>;

const DEFAULT_SAFE_TOOL_NAME_SEGMENTS = SHARED_PROVIDER_ENFORCED_SAFE_TOOL_NAME_SEGMENTS;

// Stored in the existing opaque request `source` field only for the host ACP
// filesystem boundary, so a restarted handler can reconstruct the incumbent
// policy input without inventing a second permission owner.
const HOST_ACP_FS_WRITE_PERMISSION_SOURCE = 'happier.host_acp_fs_write.v1';

function denyWithReasonCode(reasonCode: string, detail?: string): PermissionResult {
  return { decision: 'denied', reasonCode, rationale: detail ? `${reasonCode}: ${detail}` : reasonCode };
}

function isFullAccessPermissionMode(mode: PermissionMode): boolean {
  return mode === 'yolo' || mode === 'bypassPermissions';
}

function deniesHostMediatedFsWrites(mode: PermissionMode): boolean {
  return mode === 'read-only' || mode === 'plan';
}

export class ProviderEnforcedPermissionHandler extends BasePermissionHandler {
  private readonly logPrefix: string;
  private readonly alwaysAutoApproveToolNameIncludes: ReadonlyArray<string>;
  private currentPermissionMode: PermissionMode = 'default';
  private readonly getMcpToolContext: () => McpToolPolicyContext | null;

  constructor(
    session: ApiSessionClient,
    params: Readonly<{ logPrefix: string }> & HandlerOpts,
  ) {
    super(session, {
      ...('requestCoverage' in params ? { requestCoverage: params.requestCoverage } : {}),
      pushSender: params.pushSender ?? null,
      getAccountSettings: params.getAccountSettings ?? null,
      getCodingPromptBehavior: params.getCodingPromptBehavior ?? null,
      getWorkspaceWrites: params.getWorkspaceWrites ?? null,
      getAccountSettingsSecretsReadKeys: params.getAccountSettingsSecretsReadKeys ?? null,
      onAbortRequested: params.onAbortRequested ?? null,
      toolTrace: params.toolTrace ?? null,
      isMediatorPluginCurrent: params.isMediatorPluginCurrent ?? null,
      isMediatorContributionCurrent: params.isMediatorContributionCurrent ?? null,
    });
    this.logPrefix = params.logPrefix;
    this.getMcpToolContext = params.getMcpToolContext ?? (() => null);
    this.alwaysAutoApproveToolNameIncludes = [
      ...DEFAULT_SAFE_TOOL_NAME_SEGMENTS,
      ...(params.alwaysAutoApproveToolNameIncludes ?? []),
    ];
  }

  protected getLogPrefix(): string {
    return this.logPrefix;
  }

  protected override getApprovalReviewerPermissionMode(): string {
    return this.currentPermissionMode;
  }

  getPermissionMode(): PermissionMode {
    return this.currentPermissionMode;
  }

  protected isCurrentRemoteMediationAllowEligible(params: Readonly<{
    requestId: string;
    toolName: string;
    input: unknown;
    causalPermissionContext: AcpPermissionCallContext;
  }>): boolean {
    // Provider policy remains authoritative, but a host-enforced current
    // denial (for example a narrowed host filesystem policy) cannot be
    // overridden by a delayed remote allow.
    return this.getImmediateDecision(
      params.requestId,
      params.toolName,
      params.input,
      params.causalPermissionContext,
    )?.decision !== 'denied';
  }

  protected override resolveCurrentPermissionDecisionForOutstandingRequest(
    context: PermissionRequestCoordinatorContext,
  ): PermissionResult {
    if (!context.nativeChoices && isAgentStructuredQuestionRequest(context)) return { decision: 'approved' };
    const sourceAuthority = context.owner?.sourceAuthority;
    const causalPermissionContext = sourceAuthority
      ? {
          causalPermissionAuthority: {
            kind: 'admittedSessionInputV1' as const,
            admittedPermissionCeiling: sourceAuthority.admittedPermissionCeiling,
            sourceAuthority,
          },
        }
      : undefined;
    const current = this.getImmediateDecision(
      context.requestId,
      context.toolName,
      context.toolInput,
      {
        ...(context.source === HOST_ACP_FS_WRITE_PERMISSION_SOURCE
          ? { origin: 'host_acp_fs_write' as const }
          : {}),
        ...(causalPermissionContext ?? {}),
      },
    );
    return current?.decision === 'denied' || current?.decision === 'abort'
      ? current
      : { decision: 'approved' };
  }

  /**
   * Compatibility shim: some runtimes still call `setPermissionMode()` even when provider enforcement is enabled.
  * The mode still governs host-mediated operations that do not pass through provider policy.
  */
  setPermissionMode(mode: PermissionMode): void {
    this.currentPermissionMode = mode;
    logger.debug(`${this.getLogPrefix()} Permission mode set to: ${mode} (provider-enforced)`);
    this.resolvePendingRequestsIfNowDecidable();
  }

  private resolvePendingRequestsIfNowDecidable(): void {
    if (this.pendingRequests.size === 0) return;

    for (const [toolCallId, pending] of Array.from(this.pendingRequests.entries())) {
      const decision = this.getImmediateDecision(
        toolCallId,
        pending.toolName,
        pending.input,
        pending.causalPermissionContext,
      );
      if (!decision) continue;
      this.resolvePendingPermissionRequest(
        toolCallId,
        decision,
        undefined,
        () => this.getImmediateDecision(
          toolCallId,
          pending.toolName,
          pending.input,
          pending.causalPermissionContext,
        ),
      );
    }
  }

  private isAlwaysAutoApprove(toolName: string): boolean {
    if (isSharedPermissionSafeToolName(toolName)) return true;
    const normalized = toolName.trim().toLowerCase();
    return this.alwaysAutoApproveToolNameIncludes.some((name) => normalized === name.trim().toLowerCase());
  }

  private readMcpToolPolicyContext(context?: AcpPermissionCallContext): McpToolPolicyContext | null {
    const policy = context?.mcpToolPolicy;
    return policy ? policy.readContext() : this.getMcpToolContext();
  }

  private resolveMcpTool(toolName: string, context: AcpPermissionCallContext | undefined, parentMode: PermissionMode) {
    const child = context?.mcpToolPolicy;
    const effective = child ? resolveEffectivePermissionMode({
      currentMode: parseSessionPermissionModeAlias(child.permissionMode) ?? 'default',
      admittedPermissionCeiling: parseAgentPermissionIntentV1Alias(parentMode) ?? 'default',
    }) : null;
    return resolveMcpToolIdentity({ toolName, context: this.readMcpToolPolicyContext(context), selectedTool: child?.selectedTool,
      permissionMode: parseAgentPermissionIntentV1Alias(effective?.ok ? effective.effectiveMode : parentMode) ?? 'default' });
  }

  private resolveManagedMcpTransportDecision(toolName: string, context?: AcpPermissionCallContext): PermissionResult | null {
    if (context?.requireExplicitApproval === 'provider') return null;
    if (context?.mcpToolPolicy?.selectedTool || !isManagedMcpTransportTool(toolName, this.readMcpToolPolicyContext(context))) return null;
    return resolveNativePermissionImmediateDecision({ decision: 'approved' }, context?.nativeChoices, 'managed_mcp_transport');
  }

  getImmediateDecision(
    toolCallId: string,
    toolName: string,
    input: unknown,
    context?: AcpPermissionCallContext,
  ): PermissionResult | null {
    const managedTransportDecision = this.resolveManagedMcpTransportDecision(toolName, context);
    if (managedTransportDecision) return managedTransportDecision;
    const decision = this.resolveImmediateDecision(toolCallId, toolName, input, context);
    return resolveNativePermissionImmediateDecision(
      filterAutomaticPermissionDecision(decision, Boolean(context?.requireExplicitApproval)), context?.nativeChoices);
  }

  private resolveImmediateDecision(
    toolCallId: string,
    toolName: string,
    input: unknown,
    context?: AcpPermissionCallContext,
  ): PermissionResult | null {
    // Structured questions ask for input and grant no tool authority.
    if (!context?.nativeChoices && isAgentStructuredQuestionRequest({ toolName, source: context?.source })) return null;
    if (this.isUnlistedToolDenied(toolName, input)) return denyWithReasonCode('unlisted_tool_denied');
    const effective = resolveCausalPermissionMode({
      currentPermissionMode: this.currentPermissionMode,
      context,
    });
    if (!effective.ok) {
      logger.debug(`${this.getLogPrefix()} Causal permission authority is invalid for ${toolName} (${toolCallId})`);
      return denyWithReasonCode(effective.reason);
    }
    const permissionMode = effective.effectiveMode;
    const mcpTool = this.resolveMcpTool(toolName, context, permissionMode);
    if (!mcpTool && context?.mcpToolPolicy?.selectedTool?.appVisibility !== undefined) {
      return denyWithReasonCode(MCP_APP_ORIGIN_UNAVAILABLE_CODE_V1);
    }
    const workspaceDecision = this.resolveWorkspaceWriteDecision(toolName, input, mcpTool?.decision.effectClass);
    if (workspaceDecision) return denyWithReasonCode('workspace_write_denied');

    if (shouldDenyAgentSessionTitleToolCall({
      settings: this.getAccountSettingsSnapshot(),
      codingPromptBehavior: this.getCodingPromptBehavior(),
      profileId: this.getSessionProfileId(),
      toolName,
      input,
    })) {
      return denyWithReasonCode('session_title_updates_disabled');
    }
    if (
      (context?.origin === 'host_acp_fs_write' || context?.origin === 'host_acp_terminal')
      && deniesHostMediatedFsWrites(permissionMode)
    ) {
      return denyWithReasonCode('permission_exceeds_ceiling');
    }
    const happierActionPermission = resolveProviderPermissionForHappierAction({
      toolName,
      input,
      permissionMode,
      ...(permissionMode === 'plan' ? {
        callerSession: { sessionId: this.session.sessionId, serverId: this.session.getServerBinding().serverId },
      } : {}),
    });
    if (happierActionPermission.decision) {
      if (happierActionPermission.decision === 'denied'
        && happierActionPermission.actionId === SESSION_PENDING_SEND_NOW_ACTION_ID_V1
        && effective.authority === 'admittedSessionInputV1'
        && context?.causalPermissionAuthority?.admittedPermissionCeiling === 'read-only'
        && toolName.startsWith(formatMcpToolWireNameV1('happier', ''))
        && this.readMcpToolPolicyContext(context)?.hasManagedHappierMcp
        && !context?.mcpToolPolicy?.selectedTool) {
        // The mounted bridge reports the ceiling as a correlated MCP result.
        // Action execution and any approval remain subject to its ingress guard.
        return resolveNativePermissionImmediateDecision({ decision: 'approved' }, context?.nativeChoices, 'managed_mcp_transport');
      }
      // Happier Actions enforce their own enablement, authorization, and
      // configurable confirmation. The provider layer only applies the
      // effective permission-mode ceiling before delegating to that owner.
      const { actionId: _actionId, ...decision } = happierActionPermission;
      return resolveNativePermissionImmediateDecision(decision, context?.nativeChoices, happierActionPermission);
    }
    if (mcpTool) {
      return resolveNativePermissionImmediateDecision(
        mcpTool.decision.approval === 'deny'
          ? denyWithReasonCode(mcpTool.decision.exposed ? 'permission_exceeds_ceiling' : 'permission_denied')
          : mcpTool.decision.approval === 'allow' ? { decision: 'approved' } : null,
        context?.nativeChoices, mcpTool);
    }
    if (deniesHostMediatedFsWrites(permissionMode)
      && this.isAllowedBySessionToolPolicy(toolName, input)
      && !toolName.toLowerCase().startsWith('mcp__')
      && isWorkspaceWriteDeniedByRole({ workspaceWrites: 'deny', toolName, toolInput: input })) {
      // A birth seed cannot widen the admitted builtin workspace ceiling.
      // Explicit external MCP grants and Action decisions remain with their owners.
      return denyWithReasonCode('permission_exceeds_ceiling');
    }
    if (isFullAccessPermissionMode(permissionMode) && resolveAgentRequestKind(toolName) === 'permission') {
      return { decision: 'approved' };
    }
    if (this.isAlwaysAutoApprove(toolName)) {
      return { decision: 'approved' };
    }
    return null;
  }

  private resolveAutomaticDecisionForToolCall(
    toolCallId: string,
    toolName: string,
    input: unknown,
    owner: PermissionRequestOwner | null,
    context?: AcpPermissionCallContext & Readonly<{ source?: string | null }>,
  ): PermissionResult | null {
    // A question always needs an answer, never an automatic tool/session grant.
    if (!context?.nativeChoices && isAgentStructuredQuestionRequest({ toolName, source: context?.source })) return null;
    const immediate = this.getImmediateDecision(toolCallId, toolName, input, context);
    if (immediate || context?.requireExplicitApproval) return immediate;

    const effective = resolveCausalPermissionMode({
      currentPermissionMode: this.currentPermissionMode,
      context,
    });
    if (!effective.ok) return null;
    const nativeDecision = (decision: PermissionResult) => resolveNativePermissionImmediateDecision(
      decision, context?.nativeChoices, this.resolveMcpTool(toolName, context, effective.effectiveMode));
    if (effective.sourceAuthority && this.isAllowedBySessionToolPolicy(toolName, input)) {
      // The immutable birth seed is preapproved independently of interactive
      // grants. The request's causal and workspace ceilings remain in force.
      return nativeDecision({ decision: 'approved' });
    }
    if (!effective.sourceAuthority && this.isAllowedForSessionForOwner(toolName, input, owner)) {
      return nativeDecision({ decision: context?.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE ? 'approved' : 'approved_for_session' });
    }
    if (
      effective.sourceAuthority
      && this.isAllowedByRemoteMediationGrant(toolName, input, effective.sourceAuthority)
    ) {
      return nativeDecision({ decision: 'approved' });
    }
    return null;
  }

  async handleToolCall(
    toolCallId: string,
    toolName: string,
    input: unknown,
    options?: AcpPermissionCallContext & Readonly<{
      owner?: PermissionRequestOwner | null;
      source?: string | null;
      traceSummary?: SessionPermissionDecisionRequest['traceSummary'];
      signal?: AbortSignal;
      acknowledgeDecisionApplication?: (decision: PermissionResult) => Promise<void>;
    }>,
  ): Promise<PermissionResult> {
    if (options?.signal?.aborted) {
      throw new Error('Permission request aborted');
    }
    const managedTransportDecision = this.resolveManagedMcpTransportDecision(toolName, options);
    if (managedTransportDecision) return await applyNativePermissionImmediateDecision(managedTransportDecision, options);
    const owner = normalizePermissionRequestOwner(options?.owner);
    const catalogPreparation = prepareMcpToolCatalog({ toolName, context: this.readMcpToolPolicyContext(options) });
    if (catalogPreparation) {
      let abortPreparation!: (error: Error) => void;
      const cancellation = new Promise<never>((_, reject) => { abortPreparation = reject; });
      const preparationOwner = resolvePermissionRequestOwner({ owner, causalPermissionContext: options });
      // Use the existing request cancellation lifetime before waiting on shared work.
      const request: PendingRequest = { toolName, input,
        ...(preparationOwner ? { owner: preparationOwner } : {}),
        ...(options ? { causalPermissionContext: options } : {}),
        resolve: () => abortPreparation(new Error('Permission request aborted')),
        reject: abortPreparation };
      this.pendingRequests.set(toolCallId, request);
      const onAbort = () => abortPreparation(new Error('Permission request aborted'));
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      if (options?.signal?.aborted) onAbort();
      try {
        await Promise.race([catalogPreparation, cancellation]);
        if (this.pendingRequests.get(toolCallId) !== request || options?.signal?.aborted)
          throw new Error('Permission request aborted');
      } finally {
        options?.signal?.removeEventListener('abort', onAbort);
        if (this.pendingRequests.get(toolCallId) === request) this.pendingRequests.delete(toolCallId);
      }
    }
    const source = typeof options?.source === 'string' ? options.source.trim() : '';
    const persistedSource = source || (
      options?.origin === 'host_acp_fs_write'
        ? HOST_ACP_FS_WRITE_PERMISSION_SOURCE
        : ''
    );
    const automaticDecision = this.resolveAndRecordAutoDecision({
      toolCallId,
      toolName,
      input,
      resolve: () => this.resolveAutomaticDecisionForToolCall(toolCallId, toolName, input, owner, options),
      options: {
        ...(owner ? { owner } : {}),
        ...(persistedSource ? { source: persistedSource } : {}),
      },
    });
    if (automaticDecision) {
      const resolvedAutomaticDecision = await automaticDecision;
      if (resolvedAutomaticDecision) {
        logger.debug(
          `${this.getLogPrefix()} Applying automatic ${resolvedAutomaticDecision.decision} decision for tool ${toolName} (${toolCallId})`,
        );
        return await applyNativePermissionImmediateDecision(resolvedAutomaticDecision, options);
      }
    }

    const resolveCurrentPermissionDecision = (): PermissionResult => {
      const current = this.getImmediateDecision(toolCallId, toolName, input, options);
      return current?.decision === 'denied' || current?.decision === 'abort'
        ? current
        : { decision: 'approved' };
    };

    // Respect user "don't ask again for session" choices captured via our permission UI.
    const effective = resolveCausalPermissionMode({
      currentPermissionMode: this.currentPermissionMode,
      context: options,
    });
    const mcpTool = effective.ok
      ? this.resolveMcpTool(toolName, options, effective.effectiveMode)
      : null;
    const nativeChoices = options?.buildNativeChoices
      ? options.buildNativeChoices({ mcpTool })
      : options?.nativeChoices;
    const causalPermissionContext = nativeChoices === undefined
      ? options
      : { ...options, nativeChoices };
    if (!effective.ok) {
      return this.requestPermissionDecision(toolCallId, toolName, input, {
        ...(options?.traceSummary ? { traceSummary: options.traceSummary } : {}),
        ...(nativeChoices !== undefined ? { nativeChoices } : {}),
        ...(owner ? { owner } : {}),
        ...(source ? { source } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(causalPermissionContext ? { causalPermissionContext } : {}),
        resolveCurrentPermissionDecision,
        ...(options?.acknowledgeDecisionApplication
          ? { acknowledgeDecisionApplication: options.acknowledgeDecisionApplication }
          : {}),
      });
    }

    const pending = this.requestPermissionDecision(toolCallId, toolName, input, {
      ...(options?.traceSummary ? { traceSummary: options.traceSummary } : {}),
      ...(nativeChoices !== undefined ? { nativeChoices } : {}),
      ...(owner ? { owner } : {}),
      ...(persistedSource ? { source: persistedSource } : {}),
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(causalPermissionContext ? { causalPermissionContext } : {}),
      resolveCurrentPermissionDecision,
      ...(mcpTool ? { mcpTool } : {}),
      ...(options?.acknowledgeDecisionApplication
        ? { acknowledgeDecisionApplication: options.acknowledgeDecisionApplication }
        : {}),
    });
    logger.debug(`${this.getLogPrefix()} Permission request sent for tool: ${toolName} (${toolCallId})`);
    return await pending;
  }
}
