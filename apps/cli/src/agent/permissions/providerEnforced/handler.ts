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
import type { AccountSettings, CodingPromptBehaviorV1 } from '@happier-dev/protocol';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import {
  isSharedPermissionSafeToolName,
  SHARED_PROVIDER_ENFORCED_SAFE_TOOL_NAME_SEGMENTS,
} from '../permissionTaxonomy';
import { shouldDenyAgentSessionTitleToolCall } from '../codingPromptTitlePermission';
import { normalizePermissionRequestOwner, type PermissionRequestOwner } from '../permissionRequestOwner';
import { isAgentStructuredQuestionRequest } from '../requestKind';
import type { PermissionRequestCoordinatorContext } from '../permissionRequestCoordinator';
import { isMcpToolOutsideCatalog, prepareMcpToolCatalog, type McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';
import { applyNativePermissionImmediateDecision, isNativeSessionAnswerRecorded, resolveNativePermissionImmediateDecision } from '../nativePermissionChoice';

import {
  readToolPermissionFacts,
  resolveImmediateToolPermission,
  resolvePendingRunToolPermission,
  sessionGrantCountsNow,
  type ToolPermissionCallContext,
} from './immediatePolicy';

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

  private readToolPermissionFacts(toolName: string, context?: ToolPermissionCallContext) {
    return readToolPermissionFacts({
      toolName, context, currentMode: this.currentPermissionMode, readMcpToolContext: this.getMcpToolContext,
    });
  }

  getImmediateDecision(
    _toolCallId: string,
    toolName: string,
    input: unknown,
    context?: ToolPermissionCallContext,
  ): PermissionResult | null {
    return this.resolveImmediateDecision(toolName, input, context, this.readToolPermissionFacts(toolName, context));
  }

  private resolveImmediateDecision(
    toolName: string,
    input: unknown,
    context: ToolPermissionCallContext | undefined,
    facts: ReturnType<typeof readToolPermissionFacts>,
    acceptsListedToolApproval = false,
  ): PermissionResult | null {
    const session = this.session;
    return resolveImmediateToolPermission({
      toolName, toolInput: input, context, facts,
      session: {
        readCallerSession: () => ({ sessionId: session.sessionId, serverId: session.getServerBinding().serverId }),
        readConfinement: () => this.readSessionToolConfinement(toolName, input),
        acceptsListedToolApproval,
        isListed: () => this.isAllowedBySessionToolPolicy(toolName, input),
        isAlwaysAutoApproved: () => this.isAlwaysAutoApprove(toolName),
        readWorkspaceWrites: () => this.readWorkspaceWrites(),
        isTitleDenied: () => shouldDenyAgentSessionTitleToolCall({
          settings: this.getAccountSettingsSnapshot(), codingPromptBehavior: this.getCodingPromptBehavior(),
          profileId: this.getSessionProfileId(), toolName, input,
        }),
      },
    });
  }

  protected override isGrantedForSessionForOwner(
    toolName: string, input: unknown, owner: PermissionRequestOwner | null | undefined, context?: ToolPermissionCallContext,
  ): boolean {
    return super.isGrantedForSessionForOwner(toolName, input, owner)
      && sessionGrantCountsNow(this.readToolPermissionFacts(toolName, context), toolName, input);
  }

  protected override resolveSessionAnswerForPendingRequest(pending: PendingRequest): PermissionResult | null {
    const context = pending.causalPermissionContext;
    if (pending.nativeChoices === undefined) return super.resolveSessionAnswerForPendingRequest(pending);
    if (context?.requireExplicitApproval) return null;
    return this.resolveSessionAnswer(pending.toolName, pending.input, normalizePermissionRequestOwner(pending.owner),
      { ...context, nativeChoices: pending.nativeChoices }, this.readToolPermissionFacts(pending.toolName, context));
  }

  /** The one check that lets an earlier Session answer decide a request, new or already waiting. */
  private resolveSessionAnswer(
    toolName: string,
    input: unknown,
    owner: PermissionRequestOwner | null,
    context: ToolPermissionCallContext | undefined,
    facts: ReturnType<typeof readToolPermissionFacts>,
  ): PermissionResult | null {
    const { effective, mcpContext, mcpTool } = facts;
    if (!effective.ok || effective.sourceAuthority) return null;
    // The Agent only hears a single yes, so the Session answer is repeated here. MCP tools follow the rule below.
    if (!toolName.startsWith('mcp__') && sessionGrantCountsNow(facts, toolName, input)
      && isNativeSessionAnswerRecorded(context?.nativeChoices, this.getAllowedToolIdentifiersForOwner(owner))) {
      return resolveNativePermissionImmediateDecision({ decision: 'approved' }, context?.nativeChoices, 'session_grant');
    }
    if (!this.isGrantedForSessionForOwner(toolName, input, owner, context)) return null;
    // An MCP name is the whole approved subject: one server, one tool. Any other native prompt can ask for
    // more under the same name, and a catalog tool that doesn't resolve may be turned off, so those ask again.
    return resolveNativePermissionImmediateDecision(
      { decision: context?.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE ? 'approved' : 'approved_for_session' },
      context?.nativeChoices, mcpTool ?? (isMcpToolOutsideCatalog(toolName, mcpContext) ? 'session_grant' : null));
  }

  private resolveAutomaticDecisionForToolCall(
    toolName: string,
    input: unknown,
    owner: PermissionRequestOwner | null,
    context: ToolPermissionCallContext | undefined,
    facts: ReturnType<typeof readToolPermissionFacts>,
  ): PermissionResult | null {
    if (!context?.nativeChoices && isAgentStructuredQuestionRequest({ toolName, source: context?.source })) return null;
    // The preflight offer cannot answer an already pending prompt on a later mode change.
    const immediate = this.resolveImmediateDecision(toolName, input, context, facts,
      context?.buildNativeChoices?.acceptsListedToolApproval);
    if (immediate || context?.requireExplicitApproval) return immediate;

    const { effective, mcpTool } = facts;
    if (!effective.ok) return null;
    const nativeDecision = (decision: PermissionResult) =>
      resolveNativePermissionImmediateDecision(decision, context?.nativeChoices, mcpTool);
    const sessionAnswer = this.resolveSessionAnswer(toolName, input, owner, context, facts);
    if (sessionAnswer) return sessionAnswer;
    if (mcpTool?.decision.approval !== 'ask' && this.isAllowedBySessionToolPolicy(toolName, input)) {
      // Recording a birth-list approval as a session grant would replay it as a grant after reopen.
      return nativeDecision({ decision: 'approved' });
    }
    if (
      effective.sourceAuthority
      && sessionGrantCountsNow(facts, toolName, input)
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
    options?: ToolPermissionCallContext & Readonly<{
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
    let facts: ReturnType<typeof readToolPermissionFacts> | undefined;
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
      resolve: () => {
        facts = this.readToolPermissionFacts(toolName, options);
        return this.resolveAutomaticDecisionForToolCall(toolName, input, owner, options, facts);
      },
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
    const { effective, mcpTool } = facts ?? this.readToolPermissionFacts(toolName, options);
    const nativeChoices = options?.buildNativeChoices
      ? options.buildNativeChoices({ mcpTool })
      : options?.nativeChoices;
    const causalPermissionContext = nativeChoices === undefined
      ? options
      : { ...options, nativeChoices };
    if (nativeChoices && new Set(nativeChoices.choices.map(choice => choice.id)).size !== nativeChoices.choices.length) {
      // Two answers with one id cannot be told apart when the person picks one: nobody is asked, and nothing runs.
      logger.warn(`${this.getLogPrefix()} Refused a permission offer whose answers share an id: ${toolName} (${toolCallId})`);
      return { decision: 'denied' };
    }
    const disposition = resolvePendingRunToolPermission(toolName, causalPermissionContext, mcpTool);
    if (disposition) return await applyNativePermissionImmediateDecision(disposition, causalPermissionContext);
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
