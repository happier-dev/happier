import * as React from 'react';
import { useActivityFollowRulesByServerId } from '@/activity/source/activityPersonalSessionMembership';
import { hasActiveActivityAuthoredFollowRule, readActivityPersonalRuleSnapshot, readActivitySessionRuleMatches } from '@/activity/source/readActivitySessionRulePolicies';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { useStoragePathsSelector } from '@/sync/store/hooks';

export function useSessionMatchedFollowPolicies(
    serverId: string | null, sessionId: string, accountId: string | undefined,
    session: Parameters<typeof readActivitySessionRuleMatches>[2] | null,
) {
    const personalFollowRulesByServerId = useActivityFollowRulesByServerId();
    const ruleSnapshot = serverId ? readActivityPersonalRuleSnapshot({ personalFollowRulesByServerId }, serverId) : undefined;
    const readRuleFacts = serverId !== null && session !== null && ruleSnapshot?.status === 'ready'
        && ruleSnapshot.accountId === accountId && hasActiveActivityAuthoredFollowRule(ruleSnapshot);
    const organizationKey = serverId ? buildSessionOrganizationSessionKey(serverId, sessionId) : '';
    const tags = useStoragePathsSelector(readRuleFacts ? [['state', 'sessionOrganizationTagAssignmentsBySessionKey', organizationKey]] : [],
        store => readRuleFacts ? store.sessionOrganizationTagAssignmentsBySessionKey[organizationKey] : undefined);
    const folder = useStoragePathsSelector(readRuleFacts ? [['state', 'sessionOrganizationFolderAssignmentsBySessionKey', organizationKey]] : [],
        store => readRuleFacts ? store.sessionOrganizationFolderAssignmentsBySessionKey[organizationKey] : undefined);
    const workspaceRefs = useProjectAccountWorkspaceRefs(readRuleFacts);
    return React.useMemo(() => {
        if (!readRuleFacts || !serverId || !session) return undefined;
        return readActivitySessionRuleMatches({
            personalFollowRulesByServerId: { [serverId]: ruleSnapshot },
            followRuleWorkspaceRefsV1: workspaceRefs,
            followRuleTagAssignmentsBySessionKey: tags ? { [organizationKey]: tags } : undefined,
            followRuleFolderAssignmentsBySessionKey: folder ? { [organizationKey]: folder } : undefined,
        }, { serverId, sessionId }, session, Date.now()).flatMap(match => match.rule ? [match.policy] : []);
    }, [readRuleFacts, session, serverId, sessionId, ruleSnapshot, workspaceRefs, organizationKey, tags, folder]);
}
