import type { MemorySettingsV1 } from '@happier-dev/protocol';
import { SESSION_MEMORY_TRANSCRIPT_ROLES } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import type { StoredTranscriptRole } from '@/session/services/transcript/semanticTranscriptItem';

export type MemoryContentPolicy = Readonly<{
  includeUserMessages?: boolean;
  includeAssistantMessages?: boolean;
  includeReasoning?: boolean;
  includeToolSummaries?: boolean;
  includeToolOutputs?: boolean;
}>;

export const DEFAULT_MEMORY_CONTENT_POLICY: Required<MemoryContentPolicy> = {
  includeUserMessages: true,
  includeAssistantMessages: true,
  includeReasoning: false,
  includeToolSummaries: false,
  includeToolOutputs: false,
};

export function normalizeMemoryContentPolicy(policy?: MemoryContentPolicy | null): Required<MemoryContentPolicy> {
  return {
    includeUserMessages: policy?.includeUserMessages !== false,
    includeAssistantMessages: policy?.includeAssistantMessages !== false,
    includeReasoning: policy?.includeReasoning === true,
    includeToolSummaries: policy?.includeToolSummaries === true,
    includeToolOutputs: policy?.includeToolOutputs === true,
  };
}

export function resolveDeepMemoryContentPolicy(settings: MemorySettingsV1): MemorySettingsV1['contentPolicy'] {
  return settings.deep.includeToolOutput
    ? { ...settings.contentPolicy, includeToolOutputs: true }
    : settings.contentPolicy;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function shouldSkipAssistantAcpPayload(
  content: unknown,
  includeAssistantAcpMessage: boolean,
): boolean {
  if (includeAssistantAcpMessage) return false;
  if (!isRecord(content)) return false;
  if (content.type !== 'acp' && content.type !== 'codex') return false;
  const data = isRecord(content.data) ? content.data : null;
  return data?.type === 'message' || data?.type === 'reasoning';
}

export function transcriptRolesForPolicy(policy: Required<MemoryContentPolicy>): Array<'user' | 'assistant'> {
  const transcriptRoles: Array<'user' | 'assistant'> = [];
  if (policy.includeUserMessages) transcriptRoles.push('user');
  if (policy.includeAssistantMessages) transcriptRoles.push('assistant');
  return transcriptRoles;
}

const TRANSCRIPT_ROLES_WITH_EVENTS = [...SESSION_MEMORY_TRANSCRIPT_ROLES, 'event'] as const;

export function storedTranscriptRolesForPolicy(policy: Required<MemoryContentPolicy>): readonly StoredTranscriptRole[] {
  // Home includes legacy unclassified rows only when the request includes user.
  if (policy.includeReasoning || policy.includeToolSummaries || policy.includeToolOutputs) return TRANSCRIPT_ROLES_WITH_EVENTS;
  if (policy.includeAssistantMessages) return SESSION_MEMORY_TRANSCRIPT_ROLES;
  return policy.includeUserMessages ? ['user'] : [];
}
