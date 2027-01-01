import * as React from 'react';
import { useActivityFollowRulesByServerId } from '@/activity/source/activityPersonalSessionMembership';
import { hasActiveActivityAuthoredFollowRule, readActivityPersonalRuleSnapshot, type readActivitySessionRuleMatches } from '@/activity/source/readActivitySessionRulePolicies';
import { useSessionFollowRuleMatches } from './useSessionFollowRuleMatches';

export function useSessionMatchedFollowPolicies(
    serverId: string | null, sessionId: string, accountId: string | undefined,
    session: Parameters<typeof readActivitySessionRuleMatches>[2] | null,
) {
    const personalFollowRulesByServerId = useActivityFollowRulesByServerId();
    const ruleSnapshot = serverId ? readActivityPersonalRuleSnapshot({ personalFollowRulesByServerId }, serverId) : undefined;
    const rules = serverId !== null && session !== null && ruleSnapshot?.status === 'ready'
        && ruleSnapshot.accountId === accountId && hasActiveActivityAuthoredFollowRule(ruleSnapshot) ? ruleSnapshot : undefined;
    const matches = useSessionFollowRuleMatches(serverId, sessionId, session, rules);
    return React.useMemo(() => rules ? matches.flatMap(match => match.rule ? [match.policy] : []) : undefined, [rules, matches]);
}
