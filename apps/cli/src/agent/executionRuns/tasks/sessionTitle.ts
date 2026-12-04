import type { CodingPromptBehaviorV1, SessionMetadata } from '@happier-dev/protocol';
import { readCustomSessionTitleInstructionsV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import { readLlmTaskPermissionModeV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';
import { readSessionTitleInMetadata } from '@happier-dev/protocol/sessions/metadata/sessionTitle';
import { projectSessionSummaryV1, SessionOwnerCompatibilityViewV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permissions/queuedPrompt';
import { runEphemeralExecutionRunTextPrompt, type EphemeralExecutionRunTextPromptRequester } from '@/agent/runtime/bridges/executionRun/runtime/textPrompt';
import type { StoredCredentials } from '@/persistence';
import { setSessionTitle } from '@/session/services/setSessionTitle';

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

export async function generateCustomSessionTitle(params: Readonly<{
  credentials: StoredCredentials;
  requester: EphemeralExecutionRunTextPromptRequester;
  behavior: CodingPromptBehaviorV1;
  metadata: SessionMetadata | null;
  sessionId: string;
  sessionAgentTargetKey: string;
  userText: string;
  signal: AbortSignal;
  isCurrent(): boolean;
}>): Promise<void> {
  const { behavior, metadata } = params;
  const createdAsBot = SessionOwnerCompatibilityViewV1Schema.shape.createdAsBot.safeParse(metadata?.createdAsBot).data;
  if (!readCustomSessionTitleInstructionsV1(behavior, createdAsBot)) return;
  const currentTitle = readSessionTitleInMetadata(metadata);
  if (currentTitle !== null && (behavior.sessionTitleUpdates === 'initial'
    || projectSessionSummaryV1(metadata?.summary)?.source !== 'background_task')) return;
  const startedAt = Date.now();
  if (!params.isCurrent()) return;
  const task = 'session_title';
  const text = await runEphemeralExecutionRunTextPrompt({
    sessionId: null, intent: 'task', intentInput: { taskId: task, input: {
      userText: params.userText, currentTitle, sessionAgentTargetKey: params.sessionAgentTargetKey,
    } }, credentials: params.credentials,
    requester: params.requester, signal: params.signal,
    permissionMode: readLlmTaskPermissionModeV1(task),
    prompt: '',
  });
  params.signal.throwIfAborted();
  const title = text.trim();
  if (!title || /[\r\n]/u.test(title) || (currentTitle !== null && (title === 'KEEP' || title === currentTitle)) || !params.isCurrent()) return;
  const result = await setSessionTitle({ credentials: params.credentials, idOrPrefix: params.sessionId, title,
    backgroundTask: { startedAt, expectedTitle: currentTitle },
    currentness: { signal: params.signal, verifyCurrent: async () => params.isCurrent() } });
  if (!result.ok && result.code !== 'conflict') throw Object.assign(new Error(result.code), { code: result.code });
}
