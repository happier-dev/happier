/**
 * AgentMessage - Universal message types for agent communication
 *
 * This module defines the message types that flow between:
 * - Agent backends (Gemini, Codex, Claude, etc.)
 * - Happier CLI
 * - Mobile app (via Happy server)
 *
 * These types are backend-agnostic and work with any runtime that
 * emits canonical agent messages.
 *
 * @module AgentMessage
 */

import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentExecutionRunEventV1 } from '@happier-dev/protocol/runtime/agentExecutionRunV1';

/** Unique identifier for an agent session */
export type SessionId = string;

/** Unique identifier for a tool call */
export type ToolCallId = string;

/**
 * Agent status values
 */
export type AgentStatus = 'starting' | 'running' | 'idle' | 'stopped' | 'error';

/**
 * Model output message - text chunks from the agent
 */
export interface ModelOutputMessage {
  type: 'model-output';
  /** Incremental text delta (streaming) */
  textDelta?: string;
  /** Authoritative text: the identified message, or the whole turn when unkeyed. */
  fullText?: string;
  /** Stable identity shared by a message's streamed deltas and final snapshot. */
  messageId?: string;
  /** Provider reply identity when distinct from the committed message ID. */
  streamMessageId?: string;
  /** Host routing for an autonomous Run report. */
  autonomousReportTurnId?: string;
  /** This output belongs to the conversation outside its foreground prompt. */
  sessionScoped?: true;
  /** Provider classification of an assistant delta. The turn lifecycle carries settlement. */
  phase?: Extract<AgentExecutionRunEventV1, { kind: 'output-delta' }>['phase'];
}

/**
 * Status message - agent lifecycle state
 */
export interface StatusMessage {
  type: 'status';
  status: AgentStatus;
  reviewProgress?: Extract<AgentExecutionRunEventV1, { kind: 'run-progress' }>['reviewProgress'];
  /** Additional details (e.g., error message) */
  detail?: string;
}

type AcpSessionUpdateCodec = NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>;
type AcpSessionUpdateProjector = AcpSessionUpdateCodec['project'];
type AcpSessionUpdateToolMetadata = NonNullable<NonNullable<ReturnType<AcpSessionUpdateProjector>>['toolMetadata']>;
type AcpToolChildObservationProjector = NonNullable<AcpSessionUpdateCodec['projectToolChildObservations']>;

/**
 * Tool call message - agent is calling a tool
 */
export interface ToolCallMessage {
  /** A native transcript event can belong to the conversation beyond the foreground turn. */
  sessionScoped?: true;
  type: 'tool-call';
  sidechainId?: string;
  toolName: string;
  args: unknown;
  callId: ToolCallId;
  /** Stable bounded transcript identity for revision-capable producers. */
  localId?: string;
  /** Native delegation lineage established by the provider's update. */
  nativeSubagent?: AcpSessionUpdateToolMetadata['nativeSubagent'];
  /** Present on a provider-proven delegation whose children carry separate identities. */
  childObservations?: NonNullable<ReturnType<AcpToolChildObservationProjector>>;
  /** This observation enriches an existing call after the ACP accumulator settled it. */
  lateUpdate?: true;
}

/** A running tool's newest live snapshot (see the `tool-progress` runtime event). It is shown, never stored. */
export interface ToolProgressMessage {
  type: 'tool-progress';
  sidechainId?: string;
  callId: ToolCallId;
  /** Stable identity of the call whose live snapshot is being updated. */
  callLocalId?: string;
  progress: unknown;
}

/**
 * Tool result message - result from a tool call
 */
export interface ToolResultMessage {
  sessionScoped?: true;
  type: 'tool-result';
  sidechainId?: string;
  /** Native results correlate by call id and need not repeat the tool name. */
  toolName?: string;
  result: unknown;
  callId: ToolCallId;
  /** Stable identity of the originating call, for tools that can outlive their turn. */
  callLocalId?: string;
  /** Stable bounded transcript identity, domain-separated from the call identity. */
  localId?: string;
  isError?: boolean;
}

/**
 * Permission request message - agent needs user approval
 */
export interface PermissionRequestMessage {
  type: 'permission-request';
  id: string;
  reason: string;
  payload: unknown;
}

/**
 * Permission response message - user's decision
 */
export interface PermissionResponseMessage {
  type: 'permission-response';
  id: string;
  approved: boolean;
}

/**
 * File system edit message - agent modified a file
 */
export interface FsEditMessage {
  type: 'fs-edit';
  description: string;
  diff?: string;
  path?: string;
}

/**
 * Terminal output message - output from terminal commands
 */
export interface TerminalOutputMessage {
  type: 'terminal-output';
  data: string;
}

/**
 * Generic event message - extensible for agent-specific events
 */
export interface EventMessage {
  type: 'event';
  name: string;
  payload: unknown;
}

/**
 * Token count message - usage information
 */
export interface TokenCountMessage {
  type: 'token-count';
  /** Host-correlated prompt identity, retained when usage arrives after turn completion. */
  turnId?: string;
  /** Stable identity of an explicit provider delta, preserved as usage-observed identity. */
  observationId?: string;
  [key: string]: unknown;
}

/**
 * Exec approval request message (Codex-style)
 */
export interface ExecApprovalRequestMessage {
  type: 'exec-approval-request';
  call_id: string;
  [key: string]: unknown;
}

/**
 * Patch apply begin message (Codex-style)
 */
export interface PatchApplyBeginMessage {
  type: 'patch-apply-begin';
  call_id: string;
  auto_approved?: boolean;
  changes: Record<string, unknown>;
}

/**
 * Patch apply end message (Codex-style)
 */
export interface PatchApplyEndMessage {
  type: 'patch-apply-end';
  call_id: string;
  stdout?: string;
  stderr?: string;
  success: boolean;
}

/**
 * Union type of all agent messages.
 *
 * These messages are emitted by agent backends and forwarded
 * to the Happy server and mobile app.
 */
export type AgentMessage =
  | ModelOutputMessage
  | Readonly<{ type: 'model-output-retracted'; messageIds: readonly string[]; autonomousReportTurnId?: string }>
  | Readonly<{ type: 'native-subagent-chunk'; launchToolCallId: string; channel: 'assistant' | 'reasoning'; text: string }>
  | StatusMessage
  | ToolCallMessage
  | ToolProgressMessage
  | ToolResultMessage
  | PermissionRequestMessage
  | PermissionResponseMessage
  | FsEditMessage
  | TerminalOutputMessage
  | EventMessage
  | TokenCountMessage
  | ExecApprovalRequestMessage
  | PatchApplyBeginMessage
  | PatchApplyEndMessage;

/**
 * Handler function type for agent messages
 */
export type AgentMessageHandler = (msg: AgentMessage) => void;

/**
 * Type guard for model output messages
 */
export function isModelOutputMessage(msg: AgentMessage): msg is ModelOutputMessage {
  return msg.type === 'model-output';
}

/**
 * Type guard for status messages
 */
export function isStatusMessage(msg: AgentMessage): msg is StatusMessage {
  return msg.type === 'status';
}

/**
 * Type guard for tool call messages
 */
export function isToolCallMessage(msg: AgentMessage): msg is ToolCallMessage {
  return msg.type === 'tool-call';
}

/**
 * Type guard for tool result messages
 */
export function isToolResultMessage(msg: AgentMessage): msg is ToolResultMessage {
  return msg.type === 'tool-result';
}

/**
 * Type guard for permission request messages
 */
export function isPermissionRequestMessage(msg: AgentMessage): msg is PermissionRequestMessage {
  return msg.type === 'permission-request';
}

/**
 * Extract text content from a model output message
 */
export function getMessageText(msg: ModelOutputMessage): string {
  return msg.textDelta ?? msg.fullText ?? '';
}
