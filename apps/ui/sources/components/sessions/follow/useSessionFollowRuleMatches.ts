import * as React from 'react';
import { useActivityFollowRulesByServerId } from '@/activity/source/activityPersonalSessionMembership';
import { hasActiveActivityAuthoredFollowRule, readActivityPersonalRuleSnapshot, readActivitySessionRuleMatches } from '@/activity/source/readActivitySessionRulePolicies';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { hasUnreadActivityForSessionViewer } from '@/sync/domains/session/readState/sessionViewer';
import { resolveSessionPersonalAttentionForViewer, type SessionPersonalRuleMatch } from '@/sync/domains/session/readState/sessionViewerAttention';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { useProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { useStoragePathsSelector } from '@/sync/store/hooks';

const NO_MATCHES: readonly SessionPersonalRuleMatch[] = Object.freeze([]);
type ReadyRules = Extract<NonNullable<ReturnType<typeof readActivityPersonalRuleSnapshot>>, { status: 'ready' }>;

/** The Follow choices of one Home that match one Session, as the Inbox matches them. */
export function useSessionFollowRuleMatches(serverId: string | null, sessionId: string,
    session: Parameters<typeof readActivitySessionRuleMatches>[2] | null, rules: ReadyRules | undefined, nowMs?: number,
): readonly SessionPersonalRuleMatch[] {
    const matchesRules = serverId !== null && session !== null && rules !== undefined;
    // Only a rule the person wrote can ask for tags, folder or checkout; the built-in choices never do.
    const readRuleFacts = matchesRules && hasActiveActivityAuthoredFollowRule(rules);
    const organizationKey = serverId ? buildSessionOrganizationSessionKey(serverId, sessionId) : '';
    const tags = useStoragePathsSelector(readRuleFacts ? [['state', 'sessionOrganizationTagAssignmentsBySessionKey', organizationKey]] : [],
        store => readRuleFacts ? store.sessionOrganizationTagAssignmentsBySessionKey[organizationKey] : undefined);
    const folder = useStoragePathsSelector(readRuleFacts ? [['state', 'sessionOrganizationFolderAssignmentsBySessionKey', organizationKey]] : [],
        store => readRuleFacts ? store.sessionOrganizationFolderAssignmentsBySessionKey[organizationKey] : undefined);
    const workspaceRefs = useProjectAccountWorkspaceRefs(readRuleFacts);
    return React.useMemo(() => {
        if (!serverId || !session || !rules) return NO_MATCHES;
        return readActivitySessionRuleMatches({
            personalFollowRulesByServerId: { [serverId]: rules },
            followRuleWorkspaceRefsV1: workspaceRefs,
            followRuleTagAssignmentsBySessionKey: tags ? { [organizationKey]: tags } : undefined,
            followRuleFolderAssignmentsBySessionKey: folder ? { [organizationKey]: folder } : undefined,
        }, { serverId, sessionId }, session, nowMs ?? Date.now());
    }, [session, serverId, sessionId, rules, workspaceRefs, organizationKey, tags, folder, nowMs]);
}

/**
 * Unread the Home can't put on the row: a Session the person follows by default or by their own rule is matched on
 * this device. The Inbox's attention owner decides it, for this one row and only when the row or the rules change.
 */
export function useSessionFollowRuleUnread(serverId: string | null, sessionId: string,
    session: SessionListRenderableSession | null, nowMs: number): boolean {
    const rulesByServerId = useActivityFollowRulesByServerId();
    const viewer = session?.viewer;
    const candidate = session && viewer?.readState.state === 'tracking' && session.hasUnreadMessages !== true ? session : null;
    const snapshot = candidate && serverId ? readActivityPersonalRuleSnapshot({ personalFollowRulesByServerId: rulesByServerId }, serverId) : undefined;
    const matches = useSessionFollowRuleMatches(serverId, sessionId, candidate, snapshot?.status === 'ready' ? snapshot : undefined, nowMs);
    return React.useMemo(() => {
        if (!candidate?.viewer || matches.length === 0) return false;
        const attention = resolveSessionPersonalAttentionForViewer(candidate, nowMs, undefined, matches.map(match => match.policy), matches);
        return hasUnreadActivityForSessionViewer({ readState: candidate.viewer.readState, attention });
    }, [candidate, matches, nowMs]);
}
