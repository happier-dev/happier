import { projectNotificationQuestion } from '../push/notificationQuestionActions.js';
import {
  buildAgentRequestSemanticSummary,
  requiresFullFormForRemoteUserAction,
  summarizeToolInputForNotification,
  type AgentRequestKind,
} from './agentRequestSummary.js';

export function buildAgentRequestNotificationContent(params: Readonly<{
  kind: AgentRequestKind;
  sessionId: string;
  sessionTitle?: string | null;
  agentDisplayName?: string | null;
  requestId: string;
  turnId?: string;
  requestCreatedAt?: number;
  toolName: string;
  toolInput?: unknown;
  questionV1?: unknown;
  /** The host's display name for the tool (see `AgentRequestSemanticSummary.toolLabel`). */
  toolLabel?: string | null;
  toolDetails?: string | null;
  includeMessageText?: boolean;
}>): Readonly<{
  title: string;
  body: string;
  data: Record<string, unknown>;
  toolDetails: string | null;
}> {
  const type = params.kind === 'user_action' ? 'user_action_request' : 'permission_request';
  const title = resolveSessionNotificationTitle({
    sessionId: params.sessionId,
    sessionTitle: params.sessionTitle,
  });
  const agentDisplayName = normalizeDisplayText(params.agentDisplayName) ?? 'Agent';
  const summary = buildAgentRequestSemanticSummary({
    kind: params.kind,
    toolName: params.toolName,
    toolInput: params.toolInput,
    questionV1: params.questionV1,
    toolLabel: params.toolLabel,
  });
  const fullFormRequired = params.kind === 'user_action' && requiresFullFormForRemoteUserAction(summary.questions);
  const proposalHeadline = params.includeMessageText !== false && params.kind === 'user_action' && summary.questionCount === 0
    ? summary.firstQuestionText : null;
  const question = params.includeMessageText !== false && params.turnId ? projectNotificationQuestion(summary) : null;
  const toolDetails = params.includeMessageText === false ? null : !fullFormRequired && typeof params.toolDetails === 'string' && params.toolDetails.trim()
    ? params.toolDetails.trim()
    : summarizeToolInputForNotification(params.toolName, params.toolInput);
  const includeText = params.includeMessageText !== false;
  const body = question?.body ?? (params.kind === 'user_action'
    ? !includeText
      ? `${agentDisplayName} needs your input`
      : proposalHeadline
        ? `${agentDisplayName} needs your input\n${proposalHeadline}`
      : toolDetails
        ? `${agentDisplayName} needs your input for ${summary.toolLabel}\n${toolDetails}`
        : `${agentDisplayName} needs your input for ${summary.toolLabel}`
    : !includeText
      ? `${agentDisplayName} asks for permission`
      : toolDetails
        ? `${agentDisplayName} asks permission to use ${summary.toolLabel}\n${toolDetails}`
        : `${agentDisplayName} asks permission to use ${summary.toolLabel}`);

  return {
    title,
    body,
    data: {
      sessionId: params.sessionId,
      requestId: params.requestId,
      ...(params.turnId ? {
        turnId: params.turnId,
        ...(params.requestCreatedAt !== undefined ? { requestCreatedAt: params.requestCreatedAt } : {}),
      } : {}),
      ...(question ? { questionAnswerV1: question.descriptor } : {}),
      ...(includeText ? { tool: params.toolName } : {}),
      type,
      kind: params.kind,
    },
    toolDetails: toolDetails ?? null,
  };
}

function normalizeDisplayText(value: string | null | undefined): string | null {
  const normalized = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  return normalized.length > 0 ? normalized : null;
}

function resolveSessionNotificationTitle(params: Readonly<{
  sessionId: string;
  sessionTitle?: string | null;
}>): string {
  const explicitTitle = normalizeDisplayText(params.sessionTitle);
  if (explicitTitle) return explicitTitle;
  const normalizedSessionId = normalizeDisplayText(params.sessionId);
  return normalizedSessionId ? `Session ${normalizedSessionId.slice(0, 8)}` : 'Session';
}
