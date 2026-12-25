import {
  createRuntimeTranscriptProjector as createProjector,
  projectRuntimeTranscriptEvent as projectEvent,
  publishRuntimeTurnChangeSet as publishTurnChangeSet,
  type AdmittedRuntimeTranscriptProjectionParams,
  type RuntimeTranscriptProjectionParams,
} from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import type { AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';

import { readTurnDiffBudget } from '@/agent/tools/diff/turnDiffPayloadBudget';
import { readLiveToolOutputPolicy } from '@/api/session/streamedTranscriptWriter/liveToolOutputPolicy';
import { recordDaemonSkillUse } from '@/daemon/controlClient';
import type { McpServerIdentity } from '@/mcp/runtime/assignMcpWireNames';
import { recordDeliveredSkillUse } from '@/prompts/skills/runtime/recordDeliveredSkillUse';
import type { SkillUsageAccount } from '@/prompts/skills/store/skillUsage';

export {
  commitRequiredRuntimeTranscriptMessage,
  commitRuntimeTurnCancellationMarker,
  commitRuntimeTurnFailureMarker,
  RuntimeTranscriptRequiredAdmissionError,
  useSessionScopedRuntimeToolIds,
  type RuntimeTranscriptProjectionResult,
  type RuntimeTranscriptProjectionSession,
  type RuntimeTranscriptRequiredAdmissionFailureReason,
  type RuntimeTurnChangeSetPublication,
} from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';

type CliProjectionParams<T> = Omit<T, 'readTurnDiffBudget' | 'liveToolOutput' | 'recordSkillUsage' | 'mcpServerIdentities'> & Readonly<{
  mcpServerIdentities?: Readonly<Record<string, McpServerIdentity>>;
  skillDelivery?: AgentSessionSkillDelivery;
  usageAccount?: SkillUsageAccount;
  recordAdmittedSkillUse?: (skillIds: readonly string[]) => Promise<void>;
}>;

function bindCliProjection<T extends Readonly<{
  usageAccount?: SkillUsageAccount;
  skillDelivery?: AgentSessionSkillDelivery;
  recordAdmittedSkillUse?: (skillIds: readonly string[]) => Promise<void>;
}>>(params: T) {
  const { skillDelivery, usageAccount, recordAdmittedSkillUse, ...input } = params;
  const bound = { ...input, readTurnDiffBudget, liveToolOutput: readLiveToolOutputPolicy() };
  const record = recordAdmittedSkillUse ?? (usageAccount
    ? (skillIds: readonly string[]) => recordDaemonSkillUse({ skillIds, account: usageAccount })
    : undefined);
  return record ? {
    ...bound,
    recordSkillUsage: (skills: Parameters<NonNullable<RuntimeTranscriptProjectionParams['recordSkillUsage']>>[0]) =>
      recordDeliveredSkillUse(skills, skillDelivery, record),
  } : bound;
}

export function projectRuntimeTranscriptEvent(params: CliProjectionParams<RuntimeTranscriptProjectionParams>): ReturnType<typeof projectEvent> {
  return projectEvent(bindCliProjection(params));
}

export function createRuntimeTranscriptProjector() {
  const project = createProjector();
  return (params: CliProjectionParams<AdmittedRuntimeTranscriptProjectionParams & Readonly<{ priorProjection?: Promise<void> }>>) =>
    project(bindCliProjection(params));
}

export function publishRuntimeTurnChangeSet(params: Omit<Parameters<typeof publishTurnChangeSet>[0], 'readTurnDiffBudget'>): ReturnType<typeof publishTurnChangeSet> {
  return publishTurnChangeSet({ ...params, readTurnDiffBudget });
}
