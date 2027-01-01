import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
/**
 * ProviderEnforcedPermissionHandler
 *
 * ACP permission handler that only bridges provider permission requests to Happier UI.
 *
 * Provider-native permission policy remains authoritative for provider operations. Happier only
 * applies its own mode to host-mediated capabilities that bypass provider enforcement, such as
 * the ACP filesystem bridge.
 */

import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { resolvePermissionIntentFromMetadataSnapshot } from '@/agent/runtime/permissions/modeFromMetadata';
import { hasWaitingSessionPlanOffer } from '../sessionPlanOfferState';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { isToolAllowedForSession } from '../permissionToolIdentifier';

import { logger } from '@/ui/logger';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { PermissionMode } from '@/api/types';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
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
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import {
  isSharedPermissionSafeToolName,
  SHARED_PROVIDER_ENFORCED_SAFE_TOOL_NAME_SEGMENTS,
} from '../permissionTaxonomy';
import { shouldDenyAgentSessionTitleToolCall } from '../codingPromptTitlePermission';
import { normalizePermissionRequestOwner, type PermissionRequestOwner } from '../permissionRequestOwner';
import { isAgentStructuredQuestionRequest } from '../requestKind';
import type { PermissionRequestCoordinatorContext } from '../permissionRequestCoordinator';
import { prepareMcpToolCatalog, type McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';
import { applyNativePermissionImmediateDecision, resolveNativePermissionImmediateDecision } from '../nativePermissionChoice';

import {
  readToolPermissionFacts,
  readWorkspaceWriteToolCeiling,
  resolveImmediateToolPermission,
  resolvePermissionModeAfterPlan,
  resolvePendingRunToolPermission,
  resolveSessionAnswer,
  sessionGrantCountsNow,
  type ToolPermissionCallContext,
} from './immediatePolicy';

export type { PermissionResult, PendingRequest };

type HandlerOpts = Readonly<{
  requestCoverage?: import('@happier-dev/agents').AgentStateRequestCoverageOptions;
  pushSender?: PermissionRequestPushSender | null;
  getAccountSettings?: (() => AccountSettings | null) | null;
  readNotificationAccountOperation?: () => SavedSecretOperationContextV1 | undefined;
  getCodingPromptBehavior?: (() => CodingPromptBehaviorV1 | null) | null;
  getWorkspaceWrites?: (() => RoleWorkspaceWritesV1 | undefined) | null;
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
      readNotificationAccountOperation: params.readNotificationAccountOperation,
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
    const metadata = this.session.getMetadataSnapshot?.();
    const facts = readToolPermissionFacts({
      toolName, context, currentMode: this.currentPermissionMode, readMcpToolContext: this.getMcpToolContext,
      sessionModeKind: hasWaitingSessionPlanOffer(this.session.getAgentStateSnapshot?.(), metadata) ? 'plan' : resolveSessionModeKind(metadata),
    });
    const askFirstModeVersion = facts.sessionModeKind === 'ask-first' && metadata
      ? readAcpSessionModeIntentFromMetadata(metadata)?.updatedAt : undefined;
    return { ...facts, askFirstModeVersion };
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
    workspaceWriteToolCeiling?: ReturnType<typeof readWorkspaceWriteToolCeiling> | null,
  ): PermissionResult | null {
    const session = this.session;
    return resolveImmediateToolPermission({
      toolName, toolInput: input, context, facts, workspaceWriteToolCeiling,
      session: {
        nativeSandboxOn: session.getMetadataSnapshot?.()?.nativeSandbox === 'on',
        readCallerSession: () => {
          const binding = session.getServerBinding?.();
          return binding ? { sessionId: session.sessionId, serverId: binding.serverId } : undefined;
        },
        readConfinement: () => this.readSessionToolConfinement(toolName, input),
        acceptsListedToolApproval,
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
    const facts = this.readToolPermissionFacts(toolName, context);
    return isToolAllowedForSession(this.getAllowedToolIdentifiersForOwner(owner, facts.askFirstModeVersion), toolName, input)
      && sessionGrantCountsNow(facts, toolName, input);
  }

  protected override resolveSessionAnswerForPendingRequest(pending: PendingRequest): PermissionResult | null {
    const context = pending.causalPermissionContext;
    if (pending.nativeChoices === undefined) return super.resolveSessionAnswerForPendingRequest(pending);
    const facts = this.readToolPermissionFacts(pending.toolName, context);
    return resolveSessionAnswer({ toolName: pending.toolName, toolInput: pending.input,
      context: { ...context, nativeChoices: pending.nativeChoices },
      facts,
      recorded: this.getAllowedToolIdentifiersForOwner(pending.owner, facts.askFirstModeVersion) });
  }

  private resolveAutomaticDecisionForToolCall(
    toolName: string,
    input: unknown,
    owner: PermissionRequestOwner | null,
    context: ToolPermissionCallContext | undefined,
    facts: ReturnType<ProviderEnforcedPermissionHandler['readToolPermissionFacts']>,
  ): PermissionResult | null {
    if (!context?.nativeChoices && isAgentStructuredQuestionRequest({ toolName, source: context?.source })) return null;
    // The preflight offer cannot answer an already pending prompt on a later mode change.
    const writeCeiling = readWorkspaceWriteToolCeiling(toolName, input, facts, this.readWorkspaceWrites());
    const immediate = this.resolveImmediateDecision(toolName, input, context, facts,
      context?.buildNativeChoices?.acceptsListedToolApproval, writeCeiling ?? null);
    if (immediate || facts.nativePlanExit || context?.requireExplicitApproval) return immediate;

    const { effective, mcpTool } = facts;
    if (!effective.ok) return null;
    const nativeDecision = (decision: PermissionResult) =>
      resolveNativePermissionImmediateDecision(decision, context?.nativeChoices, mcpTool);
    const sessionAnswer = resolveSessionAnswer({ toolName, toolInput: input, context, facts,
      recorded: this.getAllowedToolIdentifiersForOwner(owner, facts.askFirstModeVersion) });
    if (sessionAnswer) return sessionAnswer;
    if (writeCeiling === 'ask') return null;
    if (mcpTool?.decision.approval !== 'ask'
      && (facts.sessionModeKind !== 'plan' || sessionGrantCountsNow(facts, toolName, input))
      && this.isAllowedBySessionToolPolicy(toolName, input)) {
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
      await this.withPendingRequestPreparation({
        requestId: toolCallId, toolName, input,
        owner: resolvePermissionRequestOwner({ owner, causalPermissionContext: options }) ?? undefined,
        causalPermissionContext: options,
        signal: options?.signal,
      }, async assertCurrent => {
        await catalogPreparation;
        assertCurrent();
      });
    }
    let facts: ReturnType<ProviderEnforcedPermissionHandler['readToolPermissionFacts']> | undefined;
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
        causalPermissionContext: options,
        signal: options?.signal,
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

    const resolveCurrentPermissionDecision = (carryModeAfterPlan?: boolean): PermissionResult => {
      const current = this.getImmediateDecision(toolCallId, toolName, input, options);
      if (current?.decision === 'denied' || current?.decision === 'abort') return current;
      if (!carryModeAfterPlan) return { decision: 'approved' };

      const metadata = this.session.getMetadataSnapshot?.();
      const selected = resolvePermissionIntentFromMetadataSnapshot({ metadata });
      const mode = selected && resolvePermissionModeAfterPlan({
        context: options, currentMode: selected.intent, sessionModeKind: resolveSessionModeKind(metadata, undefined, 'after-plan'),
        readConfinement: () => this.readSessionToolConfinement(toolName, input),
        readWorkspaceWrites: () => this.readWorkspaceWrites(),
      });
      return { decision: 'approved', ...(mode ? { permissionModeAfterPlan: mode } : {}) };
    };

    // Respect user "don't ask again for session" choices captured via our permission UI.
    const { effective, mcpTool } = facts ?? this.readToolPermissionFacts(toolName, options);
    const offeredChoices = options?.buildNativeChoices
      ? options.buildNativeChoices({ mcpTool })
      : options?.nativeChoices;
    const nativeChoices = options?.requireExplicitApproval === true && offeredChoices
      ? { ...offeredChoices, choices: offeredChoices.choices.filter(choice => choice.scope === 'once') }
      : offeredChoices;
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
