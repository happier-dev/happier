import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { resolveDeliveredSkillReadItemV1 } from '@happier-dev/protocol/prompts/library/promptLibraryActionOperations';
import type { SessionSkillReadItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillReadV1';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import type { DaemonAgentRuntimeTurnContributionsBridge } from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';

/** Open a Skill from the owning Session or Run's current delivered plan. */
export function createAdmittedSkillReader(params: Readonly<{
  sessionId: string;
  signal: AbortSignal;
  isCurrent(): boolean;
  readItems(): readonly SessionSkillReadItemV1[] | null;
  readAdmittedFacts: NonNullable<DaemonAgentRuntimeTurnContributionsBridge['readAdmittedFacts']>;
}>): NonNullable<ActionExecutorDeps['skillsRead']> {
  return async ({ signal, ...request }) => {
    const notFound = { ok: false as const, errorCode: 'not_found', error: 'not_found' };
    if (!params.isCurrent() || params.signal.aborted || (request.sessionId && request.sessionId !== params.sessionId)) return notFound;
    const item = resolveDeliveredSkillReadItemV1(request, params.readItems());
    if (!item) return notFound;
    const lifetime = signal ? AbortSignal.any([params.signal, signal]) : params.signal;
    const unavailable = { ok: false as const, errorCode: REQUESTER_ADMITTED_FACTS_UNAVAILABLE,
      error: 'Requester Session Skills are unavailable' };
    try {
      const fact = await params.readAdmittedFacts({ kind: 'selected_skill_body', request, item }, lifetime);
      if (fact?.kind !== 'selected_skill_body') return unavailable;
      return fact.outcome.ok ? fact.outcome.result : fact.outcome;
    } catch (error) {
      lifetime.throwIfAborted();
      if (isPluginError(error) && error.code === REQUESTER_ADMITTED_FACTS_UNAVAILABLE) return unavailable;
      throw error;
    }
  };
}
