import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
} from '@agentclientprotocol/sdk/unstable';
import type {
  SessionPermissionFollowUpPromptIntent as SessionPermissionFollowUpPromptIntentV1,
} from '@happier-dev/plugin-sdk/sessions';
import type { SessionInputAdmissionResultV1, SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol';
import type { NativePermissionChoicesV1, NativePermissionChoiceAnswerV1, SessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';

export type AcpPermissionDecisionResult = Readonly<{
  decision: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
  nativeChoice?: NativePermissionChoiceAnswerV1;
  mode?: SessionPermissionRespondRpcParamsV1['mode'];
  allowedTools?: readonly string[];
  updatedPermissions?: unknown;
  execPolicyAmendment?: SessionPermissionRespondRpcParamsV1['execPolicyAmendment'];
  rationale?: string;
  reasonCode?: string;
  personRefused?: true;
  followUpPrompt?: SessionPermissionFollowUpPromptIntentV1;
}>;

/**
 * Canonical protocol carrier stamped by the runtime from the exact terminal
 * user-input row(s) that caused this tool call. ACP only transports it.
 */
export type AcpPermissionCausalAuthority = SessionInputCausalPermissionAuthorityV1;

export type AcpPermissionCallContext = Readonly<{
  buildNativeChoices?: import('@happier-dev/agents').SessionPermissionChoicesProducerV1;
  nativeChoices?: NativePermissionChoicesV1;
  /** Display text supplied with a validated native approval. */
  promptDescription?: string;
  toolCallId?: string;
  sidechainId?: string;
  /** This offer answers a native plan review and cannot establish a lasting tool grant. */
  nativePlanReview?: true;
  /** Admit the owner's words through Session input before settling this live plan. */
  admitPlanRevision?: (localId: string, text: string, accountId: string) => Promise<SessionInputAdmissionResultV1>;
  /** The provider's explicit choice to leave Plan without approving it. */
  planExitChoiceId?: string;
  /** Live native confinement of this helper, supplied by the provider adapter. */
  nativeSubagentInheritsPlan?: true;
  /** Retained tool approval context supplied by the ACP Session owner. */
  occurrencePermissionContext?: NonNullable<import('@/agent/runtime/state/currentSessionUiTypes').HostSessionInteractionOptions['permissionContext']>;
  /** Cancellation of this exact native ACP request, independent of its turn. */
  signal?: AbortSignal;
  /** Host-only managed MCP policy input. */
  mcpToolPolicy?: Readonly<{
    permissionMode: string;
    readContext: () => import('@/mcp/runtime/resolveMcpToolIdentity').McpToolPolicyContext | null;
    selectedTool?: import('@/mcp/runtime/resolveMcpToolIdentity').SelectedMcpToolPolicyInput;
    /** The relay knows this call as the work of the person whose servers these are. */
    ownWork?: boolean;
  }>;
  origin?: 'host_acp_fs_write' | 'host_acp_terminal' | 'host_occurrence_question';
  /** Request lifetime is independent of the causal turn's permission authority. */
  lifetime?: 'turn' | 'occurrence';
  /** Authenticated Home requester for a person-initiated MCP App tool call. */
  requesterAccountId?: string;
  /** Host-only: whose turn asks. A stored question keeps it for an answer that arrives after a restart. */
  actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
  /**
   * Exact host turn that admitted this permission request. ACP transports this
   * host-stamped identity; providers and plugins never create or infer it.
   */
  turnId?: string | null;
  /**
   * Absent only for legacy/host operations that have no admitted user-input
   * cause. An own null field means an active host turn lost its authority and
   * must fail closed rather than inherit mutable Session mode.
   */
  causalPermissionAuthority?: AcpPermissionCausalAuthority | null;
  /** True admits unattributed native work. A provider prompt still uses the turn's causal authority. */
  requireExplicitApproval?: true | 'provider';
  /**
   * Host-only: the request belongs to a turn the present Session owner sent, so it answers to the Session's permission mode as
   * the user changes it, pending requests included. Background, continuation and Execution Run work never carries it
   * and keeps the ceiling it was admitted under.
   */
  followsSessionPolicy?: true;
  /** The ACP conversation uses the host’s Permissions for its native tool choices. */
  hostPermissionIntent?: true;
  /** Host-private current caller mode; the original admitted ceiling remains immutable. */
  callerPermissionMode?: string | null;
}>;

export type AcpElicitationCallContext = AcpPermissionCallContext & Readonly<{
  toolCallInput?: unknown;
}>;

/**
 * Permission handler interface for ACP backends.
 *
 * This is intentionally ACP-owned. The shared host core consumes higher-level
 * permission policy; ACP needs a narrow hook to surface tool-call approval
 * requests through the host.
 */
export interface AcpPermissionHandler {
  /**
   * Side-effect-free synchronous decision used to revalidate host-mediated effects
   * immediately before dispatch.
   */
  getImmediateDecision?(
    toolCallId: string,
    toolName: string,
    input: unknown,
    context?: AcpPermissionCallContext,
  ): AcpPermissionDecisionResult | null;

  /**
   * Handle a tool permission request.
   * @param toolCallId - The unique ID of the tool call
   * @param toolName - The name of the tool being called
   * @param input - The input parameters for the tool
   * @returns Promise resolving to permission result with decision
   */
  handleToolCall(
    toolCallId: string,
    toolName: string,
    input: unknown,
    context?: AcpPermissionCallContext,
  ): Promise<AcpPermissionDecisionResult>;

  /**
   * Handle an ACP `elicitation/create` request through the canonical session
   * interactions service.
   */
  handleElicitation?(
    request: CreateElicitationRequest,
    context?: AcpElicitationCallContext,
  ): Promise<CreateElicitationResponse>;

  /**
   * Abort one exact provider permission occurrence and settle its durable host
   * projection before returning. Execution-run wrappers use this instead of
   * the session-wide abort below so retiring one child cannot affect siblings.
   */
  abortPendingRequestAndFlush?(requestId: string, reason: string, options?: Readonly<{ preserveQuestions?: boolean }>): Promise<void>;

  abortPendingRequestsAndFlush?(
    reason: string,
    options?: Readonly<{ preserveQuestions?: boolean; keepRetainedPastTurn?: boolean }>,
  ): Promise<void>;

  /** Keep one pending request through the end of its turn because the provider keeps waiting on it. */
  retainPendingRequestPastTurn?(toolCallId: string): boolean;
}
