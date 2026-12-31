import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE, SessionQuestionContextV1Schema, type SessionQuestionContextV1, type SessionQuestionHandlerV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { isAskUserQuestionToolName, isStructuredAgentQuestion, resolveAgentRequestKind as resolveProtocolAgentRequestKind, type AgentRequestKind, buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';

export type { AgentRequestKind };

/** Host Action confirmation shares request delivery, never native tool policy. */
export const HAPPIER_ACTION_REQUEST_SOURCE = 'happier_action';
export const SESSION_NEEDS_YOU_REQUEST_SOURCE = 'session.needs_you.raise';

/** Only a Happier wait question owned by this Run can keep its bounded work open. */
export function isExecutionRunWaitQuestion(requestId: string, request: Readonly<{
  source?: unknown;
  questionV1?: unknown;
}>): boolean {
  return request.source === SESSION_NEEDS_YOU_REQUEST_SOURCE
    && readRunScopedExecutionPermissionRequestIdentity(requestId) !== null
    && SessionQuestionContextV1Schema.safeParse(request.questionV1).data?.mode === 'wait';
}

export const isAgentStructuredQuestionToolName = isAskUserQuestionToolName;

/** Approval presentation cannot turn a permission grant into an ordinary question. */
export function isAgentStructuredQuestionRequest(request: Readonly<{
  toolName: string;
  kind?: string;
  source?: string | null;
  questionV1?: unknown;
}>): boolean {
  return request.source !== NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE
    && request.source !== HAPPIER_ACTION_REQUEST_SOURCE
    && isStructuredAgentQuestion({ ...request, requestKind: request.kind });
}

/** Shared question presentation defaults; current manager/answer authority stays with its owner. */
export function resolveStructuredQuestionRequestMetadata(
  request: Parameters<typeof isAgentStructuredQuestionRequest>[0] & Readonly<{ nativeChoices?: unknown }>,
  existing?: Readonly<{ questionV1?: SessionQuestionContextV1; currentHandler?: SessionQuestionHandlerV1 }> | null,
) {
  if (request.nativeChoices || !isAgentStructuredQuestionRequest(request)) return null;
  return {
    kind: 'user_action' as const,
    questionV1: existing?.questionV1 ?? { mode: 'wait' as const, lasting: false, type: 'decision' as const },
    currentHandler: existing?.currentHandler ?? { kind: 'person' as const },
  };
}

/** Durable questions outlive a detached waiter; occurrence questions end with their native owner. */
export function isDurableAgentStructuredQuestionRequest(request: Parameters<typeof isAgentStructuredQuestionRequest>[0] & Readonly<{
  lifetime?: unknown;
  toolInput?: unknown;
}>): boolean {
  return isAgentStructuredQuestionRequest(request) && request.lifetime !== 'occurrence'
    && !buildAgentRequestSemanticSummary({ ...request, kind: 'user_action', toolInput: request.toolInput }).questions.some(question => question.isSecret);
}

/** A host-bound occurrence question requests an answer without granting tool authority. */
export function isHostOccurrenceQuestion(toolName: string, context: AcpPermissionCallContext | undefined): boolean {
  return context?.origin === 'host_occurrence_question'
    && context.lifetime === 'occurrence'
    && isAgentStructuredQuestionToolName(toolName);
}

export function resolveAgentRequestKind(toolName: string, requestKind?: unknown, questionV1?: unknown): AgentRequestKind {
  const normalized = typeof toolName === 'string' ? toolName.trim() : '';
  return resolveProtocolAgentRequestKind({ toolName: normalized, requestKind, questionV1 });
}
