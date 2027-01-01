import { accountSettingsParse, type AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectLlmTaskRunnerCandidatesFromCatalog } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';
import type { readExecutionRunBackgroundTaskIdV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import type { LlmTaskRunnerChoiceV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';
import {
  needsLlmTaskRunnerCandidatesV1,
  resolveLlmTaskRunnerChoiceV1,
  resolveLlmTaskRunnerV1,
  type LlmTaskIdV1,
  type LlmTaskRunnerCandidateV1,
  type LlmTaskRunnerResolutionV1,
  type LlmTaskRunnerUnavailableAgentV1,
} from '@happier-dev/protocol/llm/tasks/llmTaskRunnerSelection';

import type { StoredCredentials } from '@/persistence';
import type { EphemeralExecutionRunTextPromptRequester } from '@/agent/runtime/bridges/executionRun/runtime/textPrompt';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

export type LlmTaskRunnerMachineCandidates = Readonly<{
  candidates: readonly LlmTaskRunnerCandidateV1[];
  unavailableAgents: readonly LlmTaskRunnerUnavailableAgentV1[];
}>;

export function readBackgroundRunTaskChoice(params: Readonly<{
  task: Exclude<ReturnType<typeof readExecutionRunBackgroundTaskIdV1>, 'memory_hints' | undefined>;
  settings: AccountSettings;
  invocationChoice?: LlmTaskRunnerChoiceV1;
}>): LlmTaskRunnerChoiceV1 | null | undefined {
  const { task, settings, invocationChoice } = params;
  const taskChoices = {
    scm_commit_message: settings.scmCommitMessageGeneratorRunnerV1 ?? undefined,
    session_title: settings.sessionTitleRunnerV1 ?? undefined,
    voice_cleanup: settings.voiceCleanupRunnerV1 === 'inherit' ? undefined : settings.voiceCleanupRunnerV1,
    qa_feature_suggestion: undefined,
  };
  return resolveLlmTaskRunnerChoiceV1({ task, invocationChoice, taskChoice: taskChoices[task], backgroundDefault: settings.backgroundTasksDefaultRunnerV1 });
}

/** Typed failure for the task's existing failure/back-off owner. */
export class LlmTaskRunnerUnavailableError extends Error {
  readonly code = 'LLM_TASK_RUNNER_UNAVAILABLE' as const;
  constructor(
    readonly task: LlmTaskIdV1,
    readonly reason: Extract<LlmTaskRunnerResolutionV1, { ok: false }>['reason'],
    readonly unavailableAgents: readonly LlmTaskRunnerUnavailableAgentV1[],
  ) {
    super(reason === 'no_ready_agent'
      ? `No Agent on this machine is ready to run ${task}. Sign in to an Agent or choose one in Settings.`
      : `No ready Agent offers a model ${task} can use. Choose a model in Settings.`);
    this.name = 'LlmTaskRunnerUnavailableError';
  }
}

/**
 * This machine's ready Agents and models: enabled targets, signed in or
 * connected through a service. One reader with the summary model catalog.
 */
export async function readLlmTaskRunnerCandidatesOnThisMachine(
  services: Parameters<typeof import('@/session/actions/settingsCatalogServices').createCliSettingsCatalogServices>[0],
  settings?: AccountSettings,
): Promise<LlmTaskRunnerMachineCandidates> {
  const operation = services.savedSecretOperationContext;
  const selectedSettings = settings ?? (operation
    ? operation.readSnapshot()?.settings
    : getActiveAccountSettingsSnapshot()?.settings ?? accountSettingsParse({}));
  if (!selectedSettings) return { candidates: [], unavailableAgents: [] };
  const { createCliSettingsCatalogServices } = await import('@/session/actions/settingsCatalogServices');
  const catalog = await createCliSettingsCatalogServices(services).readScmDiffSummaryCatalog?.(selectedSettings, '');
  const current = operation ? operation.readSnapshot()?.settings : getActiveAccountSettingsSnapshot()?.settings ?? selectedSettings;
  return projectLlmTaskRunnerCandidatesFromCatalog(current && catalog?.isCurrent(current) ? catalog : { profiles: [] });
}

/** Resolves a task's runner using this Machine's candidates when the task needs them. */
export async function resolveLlmTaskRunnerOnThisMachine(params: Readonly<{
  task: LlmTaskIdV1;
  choice: LlmTaskRunnerChoiceV1 | null | undefined;
  sessionAgentTargetKey?: string | null;
  credentials?: StoredCredentials | null;
  requester?: EphemeralExecutionRunTextPromptRequester;
  signal?: AbortSignal;
  readCandidates?: () => Promise<LlmTaskRunnerMachineCandidates>;
}>): Promise<LlmTaskRunnerResolutionV1> {
  const machine = needsLlmTaskRunnerCandidatesV1(params.task, params.choice)
    ? await (params.readCandidates ?? (() => readLlmTaskRunnerCandidatesOnThisMachine({
      credentials: params.credentials ?? undefined,
      machineId: params.requester?.machineId,
      savedSecretOperationContext: params.requester?.savedSecretOperationContext,
      serverId: params.requester?.home?.serverId,
      serverHttpBaseUrl: params.requester?.home?.serverApiUrl,
      ...(params.signal ? { signal: params.signal } : {}),
    })))()
    : { candidates: [], unavailableAgents: [] };
  params.signal?.throwIfAborted();
  return resolveLlmTaskRunnerV1({ task: params.task, choice: params.choice, ...machine,
    ...(params.sessionAgentTargetKey !== undefined ? { sessionAgentTargetKey: params.sessionAgentTargetKey } : {}) });
}
