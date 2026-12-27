import type { ExecutionRunProfileDescriptor } from '@happier-dev/protocol/plugins/contributions/executionRunProfiles';
import {
  evaluateContributionAvailability,
  resolveInvocationContributionPolicyFacts,
} from '@/plugins/runtime/policy/evaluate';

import type { ExecutionRunProfileContributionCatalog } from './intentRegistry';

export function projectExecutionRunProfileDescriptors(
  catalog: ExecutionRunProfileContributionCatalog,
  sessionId: string | null,
): readonly ExecutionRunProfileDescriptor[] {
  return [...catalog.profileDescriptorsById.values()]
    .flatMap(({ definition: profile, qualifiedId, sourceCustody, compatibleAgentIds }) => {
      if (!compatibleAgentIds.length) return [];
      const decision = profile.availability
        ? evaluateContributionAvailability({
            availability: profile.availability,
            facts: resolveInvocationContributionPolicyFacts({
              ...(sessionId ? { sessionId } : {}),
              facts: {
                ...(compatibleAgentIds[0] ? { 'session.agentId': compatibleAgentIds[0] } : {}),
              },
            }),
          })
        : { outcome: 'visible' as const, code: 'plugin_contribution_visible' };
      if (decision.outcome === 'hidden') return [];
      return [{
        ...profile,
        id: qualifiedId,
        sourceCustody,
        compatibleAgents: [...compatibleAgentIds],
        available: decision.outcome === 'visible',
        ...(decision.outcome === 'visible' ? {} : { unavailableCode: decision.code }),
      }];
    });
}
