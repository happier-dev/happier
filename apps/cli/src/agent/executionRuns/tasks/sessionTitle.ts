import type { CodingPromptBehaviorV1, SessionMetadata } from '@happier-dev/protocol';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { usesBackgroundSessionTitleV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { readLlmTaskPermissionModeV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';
import { readSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { projectSessionSummaryV1, SessionOwnerCompatibilityViewV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import type { AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { applyDisplayTitleSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import { runEphemeralExecutionRunTextPrompt, type EphemeralExecutionRunTextPromptRequester } from '@/agent/runtime/bridges/executionRun/runtime/textPrompt';
import type { StoredCredentials } from '@/persistence';
import { setSessionTitle } from '@/session/services/setSessionTitle';
import { logger } from '@/ui/logger';

export function isSessionTitleInputForAccount(input: PermissionModeQueuedPrompt, accountId: string, serverId: string | null | undefined): boolean {
  if (input.actionRequestAttributionV1) {
    const requester = input.actionRequestAttributionV1.requester;
    return requester?.accountId === accountId && requester.serverId === serverId;
  }
  const provenance = input.inputProvenance;
  if (provenance?.kind === 'happierApp') {
    return provenance.actor.kind === 'owner'
      || (provenance.actor.kind === 'person' && provenance.actor.accountId === accountId);
  }
  return provenance?.kind === 'cli' || provenance?.kind === 'voice';
}

/**
 * What a Session is called when no model could name it: the first line of its first message.
 * Never for a Session whose messages stay with the Agent: its Home stores the title, so it would store the message.
 */
function readFirstMessageTitle(userText: string): string {
  const line = userText.split(/[\r\n]+/u).map(part => part.trim().replace(/\s+/gu, ' ')).find(Boolean) ?? '';
  // The title travels in Session metadata; a pasted one-line file must not.
  const characters = Array.from(line);
  if (characters.length <= 120) return line;
  const cut = characters.slice(0, 119).join('');
  // End at a whole word; a line without spaces (a path, many languages) is cut where the room ends.
  const lastSpace = characters[119] === ' ' ? cut.length : cut.lastIndexOf(' ');
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Names a Session whose process has no Account: no model is asked, and the title is written by the
 * Session's own client, which holds the Session key. A title already there stays.
 */
export async function nameSessionAfterFirstMessage(params: Readonly<{
  session: Readonly<{
    updateMetadata(update: (metadata: Metadata) => Metadata): Promise<void>;
    isTranscriptKeptOutsideHome?(): boolean;
  }>;
  userText: string;
  startedAt: number;
}>): Promise<void> {
  if (params.session.isTranscriptKeptOutsideHome?.()) return;
  const title = readFirstMessageTitle(params.userText);
  if (!title) return;
  await params.session.updateMetadata(metadata => applyDisplayTitleSessionMetadata(metadata, {
    title, updatedAt: params.startedAt, source: 'background_task', preserveExistingValue: true,
  }));
}

export async function nameSessionAfterNativeResume(params: Readonly<{
  session: Pick<ApiSessionClient, 'getMetadataSnapshot' | 'isTranscriptKeptOutsideHome' | 'updateMetadata'>;
  read: NonNullable<AgentSessionRuntime['readResumedConversationTitle']>;
  signal: AbortSignal;
}>): Promise<void> {
  const { session, read, signal } = params;
  if (signal.aborted || readSessionTitleInMetadata(session.getMetadataSnapshot()) !== null) return;
  const candidate = await read(signal);
  if (!candidate || signal.aborted || (candidate.source === 'message' && session.isTranscriptKeptOutsideHome())) return;
  await session.updateMetadata(metadata => {
    if (signal.aborted || (candidate.source === 'message' && session.isTranscriptKeptOutsideHome())) return metadata;
    return applyDisplayTitleSessionMetadata(metadata, { title: candidate.title, preserveExistingValue: true });
  });
}

export async function generateBackgroundSessionTitle(params: Readonly<{
  credentials: StoredCredentials;
  requester: EphemeralExecutionRunTextPromptRequester;
  behavior: CodingPromptBehaviorV1;
  metadata: SessionMetadata | null;
  sessionId: string;
  sessionAgentTargetKey: string;
  userText: string;
  /** What the person wrote, when the Agent receives more than that. */
  displayText?: string;
  signal: AbortSignal;
  isCurrent(): boolean;
  isTranscriptKeptOutsideHome(): boolean;
}>): Promise<void> {
  const { behavior, metadata } = params;
  const createdAsBot = SessionOwnerCompatibilityViewV1Schema.shape.createdAsBot.safeParse(metadata?.createdAsBot).data;
  if (!usesBackgroundSessionTitleV1(behavior, createdAsBot)) return;
  const currentTitle = readSessionTitleInMetadata(metadata);
  if (currentTitle !== null && (behavior.sessionTitleUpdates !== 'ongoing'
    || projectSessionSummaryV1(metadata?.summary)?.source !== 'background_task')) return;
  const startedAt = Date.now();
  if (!params.isCurrent()) return;
  const task = 'session_title';
  const outcome = await runEphemeralExecutionRunTextPrompt({
    sessionId: null, intent: 'task', intentInput: { taskId: task, input: {
      userText: params.userText, currentTitle, sessionAgentTargetKey: params.sessionAgentTargetKey,
    } }, credentials: params.credentials,
    requester: params.requester, signal: params.signal,
    permissionMode: readLlmTaskPermissionModeV1(task),
    prompt: '',
  }).then(text => ({ text: text.trim(), diagnostic: { reason: 'empty_output' } }), (error: unknown) => {
    if (currentTitle !== null) throw error;
    const code = readActionErrorCodeV1(error);
    return { text: '', diagnostic: { reason: 'execution_failed', ...(code ? { code } : {}) } };
  });
  params.signal.throwIfAborted();
  if (!params.isCurrent()) return;
  if (!outcome.text && currentTitle === null) {
    logger.infoFile('Background Session title model produced no title', outcome.diagnostic);
  }
  const title = outcome.text || (currentTitle === null && !params.isTranscriptKeptOutsideHome()
    ? readFirstMessageTitle(params.displayText ?? params.userText) : '');
  if (!title || /[\r\n]/u.test(title) || (currentTitle !== null && (title === 'KEEP' || title === currentTitle))) return;
  const result = await setSessionTitle({ credentials: params.credentials, idOrPrefix: params.sessionId, title,
    backgroundTask: { startedAt, expectedTitle: currentTitle },
    currentness: { signal: params.signal, verifyCurrent: async () => params.isCurrent() } });
  if (!result.ok && result.code !== 'conflict') throw Object.assign(new Error(result.code), { code: result.code });
}
